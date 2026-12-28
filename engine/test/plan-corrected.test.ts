// A high-risk ticket whose agent says it can't be done as it is written, and that Alfred then writes again:
// the user's yes is to the new text, so the okay to the old plan is for nothing, and it is planned again.
// And what the catch-up says of it, of a plan and of a question of taste, each once.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type OneOwnerWorld, oneOwnerWorld } from "../../test-support/one-owner-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { readBase } from "../src/alfred/issues.ts";
import { catchUp } from "../src/conductor/catch-up.ts";
import { pickTaste } from "../src/conductor/taste.ts";
import type { Gh } from "../src/gh.ts";
import { fileDraft } from "../src/problems/file.ts";
import { gatherProblems } from "../src/problems/gather.ts";

const HIGH = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
const NEW = { title: "Explain the page that is there", body: "### Goal\nIt names the new page." };

let w: OneOwnerWorld;
afterEach(() => w.close());

const outcomes = () => w.attempts().map(({ outcome }) => outcome);

/** The one entry the catch-up has of the ticket, and the list it is in. */
async function told() {
  const { storeFile, registryFile, settingsFile, gh } = w.runner.deps;
  const deps = { storeFile, registryFile, settingsFile, gh, now: () => w.clock.now };
  const report = await catchUp({ repo: KEY.repo, ...deps }, "requested");
  const { waiting, ready, merged, shipped, stuck, sent_back, working } = report;
  const lists = { waiting, ready, merged, shipped, stuck, sent_back, working };
  const all = Object.entries(lists).flatMap(([list, entries]) =>
    entries.map((one) => ({ list, ...one })),
  );
  expect(all).toHaveLength(1);
  return all[0];
}

/** A high-risk ticket whose plan the user okayed, and whose agent then says it can't be done as written. */
async function wrong(...acts: Parameters<typeof oneOwnerWorld>) {
  w = await oneOwnerWorld("plans", "problem", ...acts);
  w.github.issue.labels = HIGH;
  await w.sync();
  for (let i = 0; i < 2; i++) {
    await w.approve();
    await w.go();
  }
  expect(outcomes()).toEqual(["planned", "ticket_problem"]);
}

/** Alfred's corrected ticket, ready for the user to read. */
async function corrected() {
  const hands = { gh: w.github.gh, signal: new AbortController().signal };
  const base = await readBase(KEY.repo, KEY.number, hands);
  return w.read((store) => {
    gatherProblems(store, KEY.repo, w.clock.now);
    const [problem] = store.problems(KEY.repo);
    if (!problem) throw new Error("no problem was kept");
    const ready = {
      ...problem,
      state: "ready" as const,
      base,
      draft: { ...NEW, type: "docs" },
    };
    store.putProblem(ready, w.clock.now.toISOString());
    return ready;
  });
}

/** The user's yes to it, to the end, on a GitHub that takes the change. */
async function yes(problem: Awaited<ReturnType<typeof corrected>>) {
  const { storeFile, registryFile, settingsFile } = w.runner.deps;
  const gh: Gh = async (args, signal) => {
    if (args[1] !== "edit") return w.github.gh(args, signal);
    Object.assign(w.github.issue, NEW);
    return "";
  };
  const dir = join(w.w.dir, "filing");
  await mkdir(dir, { recursive: true });
  return fileDraft(
    problem,
    {
      ...{ storeFile, registryFile, settingsFile, repo: KEY.repo, agents: w.runner.agents },
      ...{ now: () => w.clock.now, starts: true },
    },
    { dir, rules: { dir, text: "" }, gh, env: {}, signal: new AbortController().signal } as never,
    () => {},
  );
}

describe("a high-risk ticket that Alfred corrected", { timeout: 60_000 }, () => {
  it("is planned again after the yes to its new text, and built only once that plan is okayed", async () => {
    await wrong("plans", "pr");
    const said = await yes(await corrected());
    expect(said).toContain("its agent plans it first, and builds nothing before you okay that");
    expect((await w.shown()).plan).toMatchObject({ step: "plans", changed: true, words: null });
    await w.go(3);
    expect(outcomes()).toEqual(["planned", "ticket_problem", "planned"]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", title: NEW.title },
      plan: { step: "waits" },
    });
    const [, , third] = await w.calls();
    expect(third?.brief).toContain("It names the new page.");
    await w.approve();
    await w.go();
    expect(outcomes().at(-1)).toBe("pr");
  });

  it("keeps its new plan waiting when the same yes is given once more: that was to the text alone", async () => {
    await wrong("plans", "pr");
    const problem = await corrected();
    await yes(problem);
    await w.go();
    expect(await yes({ ...problem, filed: KEY.number })).toContain("its plan is yours to okay");
    await w.go();
    expect((await w.shown()).plan).toMatchObject({ step: "waits" });
    expect(outcomes()).toHaveLength(3);
  });
});

describe("the catch-up has one entry of a ticket", { timeout: 60_000 }, () => {
  it("that Alfred corrected, then of its new plan, each in its own words", async () => {
    await wrong("plans");
    const problem = await corrected();
    expect(await told()).toMatchObject({
      ...{ list: "waiting", for: "stopped" },
      what: "Its agent couldn't do it, and Alfred has written it again for you to say yes to.",
    });
    await yes(problem);
    await w.go();
    expect(await told()).toMatchObject({
      ...{ list: "waiting", for: "yes", why: null },
      what: "Its plan is ready, and nothing is built before you okay it.",
      todo: "Read its plan, then okay it or say what to change.",
    });
  });

  it("with a question of taste, which makes it wait for nothing, until the user picks", async () => {
    w = await oneOwnerWorld("asks");
    await w.approve();
    await w.go();
    const one = await told();
    expect(one?.list).not.toBe("waiting");
    expect(one?.taste).toMatchObject([{ ...TASTE, current: 0 }]);
    w.read((s) => pickTaste(s, KEY, { attempt: 1, place: 0, choice: 1 }, w.clock.now));
    expect(await told()).not.toHaveProperty("taste");
  });
});
