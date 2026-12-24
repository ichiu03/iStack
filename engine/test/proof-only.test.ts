// A review that sends a pull request back for nothing but the proof the user wants: the run that makes it
// has nothing to commit, so it hands in its evidence and the pull request's text, and the same commit is
// reviewed again. Real git and the real adapters, here and on GitHub's machines; the rest are fakes.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { leavesProof } from "../../test-support/left-proof.ts";
import {
  answer,
  BRANCH,
  fixClaude,
  PR,
  PR_BODY,
  reviewWorld,
  scripted,
  type World,
} from "../../test-support/review-world.ts";
import { evidenceIn } from "../src/conductor/evidence-kept.ts";
import { triesOf } from "../src/conductor/last-try.ts";
import type { ReviewResult } from "../src/review/result.ts";

const FLOW = { timeout: 60_000 };
const WITH_PROOF = PR_BODY.replace(/^- C1.*$/m, "- C1 `page/output.txt` shows it.");

let w: World | undefined;
let cloud: CloudWorld | undefined;
afterEach(async () => {
  await w?.close();
  await cloud?.close();
  w = cloud = undefined;
});

const finding = (category: string, severity: "major" | "minor" = "major") => ({
  ...{ file: null, line: null, severity, category },
  ...{ title: "The proof the user wants to see wasn't handed in", body: "A test is no video." },
});
const forProof = answer("fix", [], { findings: [finding("proof")] });

/** A ticket sent back with `first`, whose fix run does `steps` and hands in; then what else is answered. */
const sentBack = (first: unknown, steps: (w: World) => string, ...more: unknown[]) =>
  back({ first, steps, more });
async function back(how: {
  first: unknown;
  steps: (w: World) => string;
  more?: unknown[];
  theirs?: boolean;
}) {
  const { first, steps, more = [], theirs = false } = how;
  const claude = scripted("claude", [first, ...more]);
  const made = await reviewWorld({ reviewers: [claude.reviewer], realFixes: true });
  w = made;
  made.github.issue.body += "\n### Proof wanted\nThe real output of the page.\n";
  await made.sync();
  await made.run();
  if (theirs) await made.push({ "mine.md": "the user's own\n" });
  await made.review();
  expect(made.ticket().state).toBe(theirs ? "awaiting_approval" : "approved");
  await fixClaude(made, WITH_PROOF);
  const path = join(made.bin, "claude");
  const script = (await readFile(path, "utf8")).replace(
    /echo fixed.*\ngit add.*\n/,
    () => `${steps(made)}\n`,
  );
  await writeFile(path, script);
  return { w: made, seen: claude.seen, head: made.github.head };
}
const proves = (one: World) => leavesProof(one.file("made"), "page");
const rounds = (one: World) =>
  one.inStore((store) => ({
    rounds: store.fixRounds(one.key.repo, one.key.number),
    asked: store.fixesAskedOf(one.key.repo, one.key.number).map(({ attempt }) => attempt),
    tries: store.failedTries(one.key.repo, one.key.number),
    said: triesOf(store, one.key).length,
  }));
const briefOf = async (one: World) =>
  readFile((one.ticket().attempts.at(-1)?.log ?? "").replace(/\.log$/, ".brief.md"), "utf8");

describe("a pull request sent back for nothing but its proof", FLOW, () => {
  it("is handed in with no commit: its evidence is kept, its text changed, and the same commit reviewed again", async () => {
    const { w, seen, head } = await sentBack(forProof, proves, answer("ship"));
    await w.run();
    expect(await briefOf(w)).toMatch(
      /if that takes\s+no change to the repo's files, commit nothing/,
    );
    expect(w.ticket()).toMatchObject({
      state: "in_review",
      attempts: [{}, { outcome: "pr", reason: null, pr: PR }],
    });
    expect(w.github.head).toBe(head);
    expect(w.github.pr.body.trim()).toBe(WITH_PROOF.trim());
    const kept = await evidenceIn(w.file("evidence")).of(w.key);
    expect(kept).toMatchObject([{ attempt: 2, shown: [{ name: "page" }] }]);
    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([head, head]);
    expect(seen[1]?.pr.body).toContain("page/output.txt");
    expect(seen[1]?.proof.shown).toEqual({ kept: ["page/output.txt"], missing: [] });
    // Its row names only that file, which this ticket asked for: that is proof named, and it is done.
    const { criteria, reasons } = await w.evidence();
    expect(criteria).toMatchObject([{ status: "proven", proof: [{ kind: "shown", ok: true }] }]);
    expect(reasons).toEqual([]);
    expect((await w.inReview())?.review).toMatchObject({ verdict: "ship", done: true, head });
    // One agent's look at new proof is no word against another's, so it takes no group of them.
    expect(w.inStore((store) => store.contested(w.key.repo, w.key.number))).toBeNull();
    await w.review(); // once for each time it was handed in
    expect(seen).toHaveLength(2);
    expect(rounds(w)).toEqual({ rounds: 1, asked: [1], tries: 1, said: 1 });
  });

  it("counts as a round each time, so it comes to the user at last", async () => {
    const { w, seen, head } = await sentBack(forProof, proves, forProof, forProof);
    await w.run();
    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([head, head]);
    expect(rounds(w)).toEqual({ rounds: 2, asked: [1, 2], tries: 2, said: 2 });
    // The report on what was sent back has both, and the user's Review again forgets both.
    const since = { since: "2000", until: "3000" };
    const reported = () =>
      w.inStore((store) => store.sentBack(w.key.repo, since.since, since.until));
    expect(reported()).toHaveLength(2);
    const ever = w.inStore((store) => store.allSentBack(w.key.repo, w.key.number));
    expect(ever).toMatchObject([{ reviewedHead: head }, { reviewedHead: head }]);
    w.inStore((store) => store.forgetReviews(w.key.repo, w.key.number));
    expect(rounds(w)).toEqual({ rounds: 0, asked: [], tries: 0, said: 0 });
    expect(reported()).toHaveLength(0);
  });

  it("is no hand-in when its text can't be changed, which is all there was of it", async () => {
    const { w, seen } = await sentBack(forProof, proves);
    const { gh } = w.runner.deps;
    w.runner.deps.gh = async (args, signal) => {
      if (args[0] === "pr" && args[1] === "edit") throw new Error("Could not resolve host");
      return gh(args, signal);
    };
    await w.run();
    expect(w.ticket().attempts.at(-1)).toMatchObject({ pr: null });
    expect(w.ticket().attempts.at(-1)?.reason).toMatch(/^couldn't push to PR #107/);
    await w.review();
    expect(seen).toHaveLength(1);
  });

  it("makes no commit iStack's own that somebody else put there", async () => {
    const { w, head } = await back({ first: forProof, steps: proves, theirs: true });
    await w.run();
    expect(w.ticket()).toMatchObject({ state: "in_review", attempts: [{}, { outcome: "pr" }] });
    expect(w.inStore((store) => store.isOwnCommit(w.key, head))).toBe(false);
  });

  it("may still have a commit, which is reviewed as any other", async () => {
    const commits =
      "echo more > more.md; git add . && git -c user.name=f -c user.email=f@x.test commit -qm More";
    const { w, seen, head } = await sentBack(
      forProof,
      (one) => `${proves(one)}\n${commits}`,
      answer("ship"),
    );
    await w.run();
    expect(w.github.git("rev-parse", `${w.github.head}^`)).toBe(head);
    await w.review();
    expect(seen.map((input) => input.pr.head)).toEqual([head, w.github.head]);
  });
});

describe("a pull request sent back for more than its proof", FLOW, () => {
  it.each<[string, unknown]>([
    ["another problem", answer("fix", ["major"])],
    [
      "another beside it",
      answer("fix", ["major"], { findings: [finding("proof"), finding("wrong")] }),
    ],
    [
      "a line that isn't met",
      answer("fix", [], {
        findings: [finding("proof")],
        criteria: [{ id: "C1", status: "unmet", proof: "ran it", why: "it isn't there" }],
      }),
    ],
  ])("isn't handed in without a commit: %s", async (_what, first) => {
    const { w, seen } = await sentBack(first, proves);
    await w.run();
    expect(await briefOf(w)).not.toContain("commit nothing");
    expect(w.ticket().attempts.at(-1)?.reason).toContain("it asked for a PR but committed nothing");
    expect(w.github.pr.body.trim()).toBe(PR_BODY.trim());
    await w.review();
    expect(seen).toHaveLength(1);
  });
});

it("may be handed in with no commit from GitHub's machines too", FLOW, async () => {
  cloud = await cloudWorld({ script: "" });
  const c = cloud;
  const done = `echo '{"type":"result","subtype":"success","is_error":false}'`;
  const agent = await readFile(c.hub.agent, "utf8");
  await writeFile(
    c.hub.agent,
    `${agent}
if [ -e page.md ]; then
  ${leavesProof(c.file("made"), "page")}
  echo 'See page/output.txt' > "$box/pr-body.md"
else
  echo page > page.md; commit Page
  echo Page > "$box/pr-title.txt"; echo Page > "$box/pr-body.md"
fi
${done}
`,
  );
  await c.sync();
  await c.approve();
  await c.go();
  const head = execFileSync("git", ["-C", c.w.origin, "rev-parse", BRANCH], {
    encoding: "utf8",
  }).trim();
  c.read((store) => {
    const at = c.clock.now.toISOString();
    const review = {
      ...{ ...KEY, head, attempt: 1, pr: PR, adapter: "claude", started_at: at },
      ...{ owner_pid: 1, owner_started: "then" },
    };
    const result = {
      ...forProof,
      reviewedHead: head,
      adapter: "claude",
    } as unknown as ReviewResult;
    store.startReview(review, 0);
    store.endReview(review, { result, comment: "", usd: 0, ended_at: at });
    store.setState(KEY.repo, KEY.number, "awaiting_approval", c.clock.now);
  });
  const { gh } = c.runner.deps;
  const edited: string[] = [];
  const view = { state: "OPEN", headRefOid: head, baseRefName: "main", body: "" };
  const answers: [call: string, said: string][] = [
    ["/pulls/107/files", '[[{"filename":"page.md","status":"added"}]]'],
    ["/issues/107/events", "[[]]"],
    ["pr view", JSON.stringify(view)],
    ["pr edit", ""],
  ];
  const engine = c.engine({
    gh: async (args, signal) => {
      const asked = args.slice(0, 2).join(" ");
      const known = answers.find(([call]) => asked === call || args.at(-1)?.includes(call));
      if (!known || args.includes("--jq")) return gh(args, signal);
      if (asked === "pr edit")
        edited.push(await readFile(args[args.indexOf("--body-file") + 1] ?? "", "utf8"));
      return known[1];
    },
  });
  await c.approve();
  await c.go(1, engine);
  expect(c.attempts()).toMatchObject([{}, { outcome: "pr", reason: null, pr: PR, fix_pr: PR }]);
  expect(c.read((store) => store.cloudRun({ ...KEY, attempt: 2 }))).toBeDefined();
  expect(c.state()).toBe("in_review");
  expect(edited).toEqual([expect.stringContaining("See page/output.txt")]);
  expect(await evidenceIn(c.file("evidence")).of(KEY)).toMatchObject([
    { attempt: 2, shown: [{ name: "page" }] },
  ]);
  c.read((store) => {
    expect(store.review({ ...KEY, head })).toMatchObject({ counted: false });
    expect(store.fixRounds(KEY.repo, KEY.number)).toBe(1);
  });
});
