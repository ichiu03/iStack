// A plan and a question of taste made on GitHub's machines: both come back as from a run on this Mac, and
// a run that only plans may change nothing there either. So does what a fix run disputes.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import { issue } from "../../test-support/github-fake.ts";
import { seededReview } from "../../test-support/review-seed.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { pickTaste } from "../src/conductor/taste.ts";
import type { ReviewResult } from "../src/review/result.ts";

let world: CloudWorld;
afterEach(() => world.close());

const branches = () =>
  execFileSync("git", ["-C", world.w.origin, "for-each-ref", "--format=%(refname:short)"], {
    encoding: "utf8",
  }).trim();
/** An engine to which GitHub shows the pull request as its branch is. */
const seesPr = () => {
  const { gh } = world.runner.deps;
  const git = ["-C", world.w.origin, "rev-parse", "istack/7/claude-code/1"];
  return world.engine({
    gh: async (args, signal) => {
      const [noun, verb] = args;
      if (args.some((one) => one.includes("pulls/107/files")))
        return JSON.stringify([[{ filename: "page.md", status: "added" }]]);
      if (`${noun} ${verb}` !== "pr view" || args.includes("--jq")) return gh(args, signal);
      const headRefOid = execFileSync("git", git, { encoding: "utf8" }).trim();
      return JSON.stringify({ state: "OPEN", headRefOid, body: "", baseRefName: "main" });
    },
  });
};
const DONE = JSON.stringify({ type: "result", subtype: "success", is_error: false });
const shown = async () => (await world.board()).tickets[0];

/** A high-risk ticket, approved, with the cloud on. */
async function highRisk(...plan: Act[]) {
  world = await cloudWorld({ plan });
  const high = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
  world.github.issue = issue(7, high);
  await world.sync();
  await world.approve();
}

describe("in the cloud", { timeout: 60_000 }, () => {
  it("a high-risk ticket is planned at its own hard limit, and built only after the okay", async () => {
    await highRisk("plans", "pr");
    await world.go();
    expect(world.attempts()).toMatchObject([{ outcome: "planned", pr: null, usd: 3 }]);
    expect(world.place()).toMatchObject({ state: "finished" });
    expect(await shown()).toMatchObject({
      state: "awaiting_approval",
      plan: { step: "waits", words: { changes: expect.anything() } },
    });
    expect(branches()).toBe("main");
    const [run] = world.runs();
    const { request } = world.asked(run as NonNullable<typeof run>);
    expect(request).toMatchObject({ look: "yes", usd: "3.00", minutes: "15" });
    await world.approve();
    await world.go();
    const [, built] = await world.calls();
    expect(built?.brief).toContain("saved settings");
    expect(world.attempts()[1]).toMatchObject({ outcome: "pr", pr: 107, usd: 15 });
    expect(world.state()).toBe("in_review");
  });

  it("commits that come with a plan are thrown away, and the user is told", async () => {
    await highRisk("plans-and-commits");
    await world.go();
    expect(await shown()).toMatchObject({ plan: { step: "waits", thrown_away: true } });
    expect(branches()).toBe("main");
    expect(world.read((store) => store.lastSaved(KEY.repo, KEY.number))).toBeUndefined();
  });

  it("a plan whose engine went meanwhile still waits for the okay with the next one", async () => {
    await highRisk("plans", "pr");
    expect(world.engineThat("killed", "after", "actions/runs/")).toBe("SIGKILL");
    await world.recover();
    expect(await shown()).toMatchObject({ plan: { step: "waits" } });
    expect(world.runs()).toHaveLength(1);
  });

  it("a question of taste comes back, and the answer picked is built there on the same pull request", async () => {
    world = await cloudWorld({ plan: ["asks", "pr"] });
    await world.approve();
    await world.go();
    const [question] = (await shown())?.taste ?? [];
    expect(question).toMatchObject({ current: 0 });
    world.read((store) =>
      pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1 }, world.clock.now),
    );
    await world.go(1, seesPr());
    expect(world.attempts()[1]).toMatchObject({ outcome: "pr", pr: 107, fix_pr: 107 });
    expect(world.read((store) => store.cloudRun({ ...KEY, attempt: 2 }))).toBeDefined();
    expect((await shown())?.taste).toMatchObject([{ current: 1 }]);
  });

  it("what a fix run disputes comes back, and is an answer with no commit there too", async () => {
    const asks = `echo T > "$box/pr-title.txt"; echo B > "$box/pr-body.md"`;
    const first = `echo page > page.md; commit 'Page'; ${asks}`;
    const fix = `echo 'The page in /home/agent/repo/page.md is right.' > "$box/disputed.md"`;
    world = await cloudWorld({
      script: `if [ -e page.md ]; then ${fix}\nelse ${first}\nfi\necho '${DONE}'`,
    });
    await world.approve();
    await world.go();
    const tip = ["-C", world.w.origin, "rev-parse", "istack/7/claude-code/1"];
    const head = execFileSync("git", tip, { encoding: "utf8" }).trim();
    const at = world.clock.now.toISOString();
    const found = {
      severity: "major" as const,
      title: "The page is wrong",
      body: "It is.",
      category: "wrong",
    };
    const result: ReviewResult = {
      ...{ verdict: "fix", findings: [{ file: null, line: null, ...found }], criteria: [] },
      ...{ summary: "It fails.", reviewedHead: head, adapter: "fresh-agent", model: "m" },
      ...{ costUsd: 1, minutes: 1 },
    };
    world.read((store) => {
      const review = { ...seededReview(KEY.repo, KEY.number, head), pr: 107, started_at: at };
      store.startReview(review, 0);
      store.endReview(review, { result, comment: "", usd: 1, ended_at: at });
      store.keepOwnCommit(KEY, head, 1);
      store.setState(KEY.repo, KEY.number, "awaiting_approval", world.clock.now);
    });
    await world.approve();
    await world.go(1, seesPr());
    expect(world.attempts()[1]).toMatchObject({ outcome: "pr", pr: 107, fix_pr: 107 });
    expect(world.read((store) => store.cloudRun({ ...KEY, attempt: 2 }))).toBeDefined();
    expect(world.read((store) => store.disputes(KEY.repo, KEY.number))).toMatchObject([
      { attempt: 2, head, words: "The page in page.md is right." },
    ]);
    expect(world.state()).toBe("in_review");
  });

  it("a login refused there while a pick is built leaves the finished work in review", async () => {
    world = await cloudWorld({ plan: ["asks"] });
    await world.approve();
    await world.go();
    world.read((store) =>
      pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1 }, world.clock.now),
    );
    const refused = JSON.stringify({
      ...{ type: "result", subtype: "success", is_error: true, terminal_reason: "api_error" },
      ...{ api_error_status: 401, result: "Invalid bearer token" },
    });
    writeFileSync(world.hub.agent, `#!/bin/sh\ncat > /dev/null; echo '${refused}'; exit 1\n`);
    await world.go(1, seesPr());
    expect(await shown()).toMatchObject({
      state: "in_review",
      taste: [{ current: 0, went: "missed", why: expect.stringContaining("login") }],
    });
  });
});
