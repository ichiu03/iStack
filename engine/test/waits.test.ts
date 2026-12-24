// A ticket starts only once every ticket it waits for has merged, then by itself and once; one that
// never could goes to the user, and nothing else is held up. The clock is the test's.
import { DatabaseSync } from "node:sqlite";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, REGISTRY, type RunIssue } from "../../test-support/worker-fake.ts";
import { type CatchUp, ROUTES, type Ticket, UNDO_MS } from "../src/api.ts";
import { claimRun } from "../src/conductor/dispatch.ts";
import { routingInput } from "../src/conductor/route.ts";
import { bodyFacts } from "../src/conductor/store.ts";
import { readRunLimits } from "../src/registry.ts";

const REPO = "owner/repo";
const MINUTE = 60_000;
const waitsFor = (text: string, heading = "### Waits for") =>
  `### Goal\nDo it.\n\n${heading}\n${text}`;
/** A ticket whose issue says it waits for `text`. */
const ticket = (number: number, text = "none", over: Partial<RunIssue> = {}): RunIssue => ({
  ...issue(number, DOCS_TICKET),
  body: waitsFor(text),
  ...over,
});

let w: StartsWorld;
afterEach(() => w.close());
beforeEach(async () => {
  w = await startsWorld(ticket(7), ticket(8, "#7"), ticket(9));
  // A sync stamps tickets by the real clock, and what GitHub said is only good if it was said later.
  w.clock.now = new Date(2100, 0, 1, 12);
});

/** The tickets given a worker so far; sorted, as two started in one look come in either order. */
const startedRuns = () => w.runs.map((run) => run.context.attempt.number).sort((a, b) => a - b);

/** Approves tickets together, lets their undo time pass, then looks at the starts twice. */
async function approveAll(...numbers: number[]) {
  for (const number of numbers) expect((await w.approve(number)).status).toBe(200);
  w.pass(UNDO_MS);
  await w.poll();
  await w.poll();
}

const merge = (number: number) =>
  w.inStore((store) => store.setState(REPO, number, "merged", w.clock.now));

/** Ends a ticket's run with its PR, and merges that. */
async function finish(number: number) {
  await w.end(number);
  merge(number);
}

const WAITS_FOR_7 = "waiting for #7; it starts by itself once that has merged";
const FIX = "; correct that on its issue, then try again";

/** Expects a ticket to be with the user, never started, for `reason`. */
async function expectStuck(number: number, reason: string) {
  expect(await w.shown(number)).toMatchObject({
    ...{ state: "needs_user", category: "needs_yes", start: null },
    reason: `${reason}${FIX}`,
  });
  expect(w.attempts(number)).toEqual([]);
}

describe("a ticket that waits for another", () => {
  it("says so, and starts by itself, once, when that one has merged", async () => {
    await approveAll(8, 7);
    expect(startedRuns()).toEqual([7]);
    const waiting = { state: "approved", category: "working" };
    const start = { state: "ticket", why: WAITS_FOR_7 };
    expect(await w.shown(8)).toMatchObject({ ...waiting, start });
    await w.end(7);
    await w.poll();
    expect(w.state(7)).toBe("in_review");
    expect(await w.shown(8)).toMatchObject({ ...waiting, start }); // a PR isn't a merge
    merge(7);
    for (let look = 0; look < 3; look++) await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
    await w.end(8);
    w.pass(60 * MINUTE);
    await w.poll();
    expect(w.attempts(8)).toMatchObject([{ attempt: 1, outcome: "pr" }]);
  });

  it("starts once when several engines see the merge at the same moment", async () => {
    await approveAll(8, 7);
    expect(startedRuns()).toEqual([7]);
    await finish(7);
    await Promise.all(
      [w.starts, w.newEngine().starts, w.newEngine().starts].map((starts) => w.poll(starts)),
    );
    expect(startedRuns()).toEqual([7, 8]);
    expect(w.attempts(8)).toHaveLength(1);
  });

  it("is read from the older Depends on section too", async () => {
    w.github.issues = [ticket(7), ticket(8, "", { body: waitsFor("#7", "### Depends on") })];
    await w.sync();
    await approveAll(8);
    expect(startedRuns()).toEqual([]);
    expect((await w.shown(8)).start?.why).toBe(WAITS_FOR_7);
  });

  it("says so in the report of what the user missed", async () => {
    await approveAll(8);
    const { body } = await w.post(ROUTES.catchUp, { reason: "requested" });
    const doing = (body.report as CatchUp).working.map((one) => [one.number, one.doing]);
    expect(doing).toEqual([[8, `Approved, and ${WAITS_FOR_7}.`]]);
  });

  it("is waiting there, and not with the user or stuck, though the one it waits for is", async () => {
    w.github.issues = [ticket(7, "#7"), ticket(8, "#7"), ticket(9)];
    await w.sync();
    await approveAll(7, 8);
    const { body } = await w.post(ROUTES.catchUp, { reason: "requested" });
    const { waiting, stuck, working } = body.report as CatchUp;
    expect(stuck).toEqual([]);
    expect(waiting.map((one) => one.number)).not.toContain(8);
    expect(waiting.find((one) => one.number === 7)).toMatchObject({
      ...{ for: "stopped", why: `it waits for itself${FIX}` },
      recommended: { pick: "Correct what its issue says it waits for, then try again." },
    });
    expect(working).toMatchObject([
      { number: 8, doing: expect.stringMatching(/^Approved, and waiting for #7; #7 is stuck/) },
    ]);
  });

  it("waits for every one it names", async () => {
    w.github.issues = [ticket(7), ticket(8, "#7 and #9"), ticket(9)];
    await w.sync();
    await approveAll(7, 9, 8);
    const both = "waiting for #7 and #9; it starts by itself once both have merged";
    expect((await w.shown(8)).start?.why).toBe(both);
    await finish(7);
    await w.poll();
    expect((await w.shown(8)).start?.why).toBe(WAITS_FOR_7.replace("#7", "#9"));
    expect(startedRuns()).toEqual([7, 9]);
    await finish(9);
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 9]);
  });

  it("goes by the text the user approved, not a later edit", async () => {
    await approveAll(8);
    w.github.issues = [ticket(7), ticket(8, "none"), ticket(9)];
    await w.sync();
    await w.poll();
    expect(startedRuns()).toEqual([]);
    const back = await w.shown(8);
    expect(back).toMatchObject({ state: "awaiting_approval", start: null });
    expect(back.reason).toContain("not started: the issue changed since you approved it");
    await approveAll(8); // the edit, approved
    expect(startedRuns()).toEqual([8]);
  });

  it("isn't in a circle by an edit nobody has approved", async () => {
    await w.approve(7, {}); // with "none"
    w.github.issues = [ticket(7, "#8"), ticket(8, "#7")];
    await w.sync();
    await approveAll(8);
    expect(await w.shown(8)).toMatchObject({ state: "approved", start: { why: WAITS_FOR_7 } });
  });

  it("goes by that one's run and PR while they are under way, not by its closed issue", async () => {
    await approveAll(7, 8);
    w.github.issues = [ticket(7, "none", { state: "CLOSED" }), ticket(8, "#7")];
    for (const state of ["running", "in_review"]) {
      if (state === "in_review") await w.end(7);
      expect(w.state(7)).toBe(state);
      await w.sync();
      w.pass(6 * MINUTE);
      await w.poll();
      expect(await w.shown(8)).toMatchObject({ state: "approved", start: { why: WAITS_FOR_7 } });
    }
  });

  it("says that rather than that every slot is taken, by itself and with Run", async () => {
    w.github.issues = [ticket(7), ticket(8, "#7"), ticket(9), ticket(10), ticket(11, "#7")];
    await w.sync();
    await approveAll(9, 10, 8);
    expect(startedRuns()).toEqual([9, 10]); // the most at once
    await w.approve(11, {});
    expect((await w.run(11)).body.error).toContain(WAITS_FOR_7);
    await w.poll();
    for (const number of [8, 11]) {
      const start = { state: "ticket", why: WAITS_FOR_7 };
      expect((await w.shown(number)).start).toMatchObject(start);
    }
  });

  it("doesn't start with Run either, but then starts by itself", async () => {
    await w.approve(8, {}); // asks for no start
    const refused = await w.run(8);
    expect(refused).toMatchObject({
      status: 409,
      body: { error: `ticket ${REPO}#8 hasn't started yet: ${WAITS_FOR_7}` },
    });
    expect(startedRuns()).toEqual([]);
    expect((await w.shown(8)).start).toMatchObject({ state: "ticket", why: WAITS_FOR_7 });
    await approveAll(7);
    await finish(7);
    await w.poll();
    await w.poll();
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("isn't started by Run while its start waits, nor given a second start", async () => {
    await approveAll(8, 7);
    const queued = w.inStore((store) => store.start(REPO, 8)?.id);
    expect((await w.run(8)).status).toBe(409);
    expect(w.inStore((store) => store.start(REPO, 8)?.id)).toBe(queued);
    expect(startedRuns()).toEqual([7]);
  });

  it("can still be undone", async () => {
    await approveAll(8, 7);
    expect((await w.unapprove(8)).status).toBe(200);
    await finish(7);
    await w.poll();
    expect(startedRuns()).toEqual([7]);
  });

  it("goes on waiting over an engine restart, then starts once", async () => {
    await approveAll(8, 7);
    await w.starts.stop();
    const { starts } = w.newEngine();
    await w.poll(starts);
    expect((await w.shown(8)).start?.why).toBe(WAITS_FOR_7);
    await finish(7);
    await w.poll(starts);
    await w.poll(starts);
    expect(startedRuns()).toEqual([7, 8]);
  });

  it("waits for a slot like any other once that one has merged", async () => {
    w.github.issues = [ticket(7), ticket(8, "#7"), ticket(9), ticket(10)];
    await w.sync();
    await approveAll(8, 7, 9);
    expect(startedRuns()).toEqual([7, 9]);
    await finish(7);
    await w.approve(10);
    w.pass(UNDO_MS);
    // The undo time of #10 is over too, but #8 was due first.
    await w.poll();
    expect(startedRuns()).toEqual([7, 8, 9]);
    expect((await w.shown(10)).start?.state).toBe("slot");
  });
});

describe("the claim itself", () => {
  /** Claims a run of #8 as a dispatcher does once it has asked GitHub, with no look at the starts. */
  const claim = async () => {
    const run = {
      ...{ input: await routingInput(REGISTRY, w.file("settings")) },
      ...{ limits: await readRunLimits(REGISTRY), places: { workDir: "/no", runsDir: "/no" } },
      ...{ owner: { pid: 1, started: "now" }, author: "owner", trusted: ["owner"] },
      bodyHash: bodyFacts(waitsFor("#7")).hash,
    };
    return w.inStore((store) => claimRun(store, { repo: REPO, number: 8 }, run, w.clock.now));
  };

  it("turns down a ticket whose wait isn't over, whoever asks", async () => {
    await w.approve(8);
    expect(await claim()).toEqual({ back: WAITS_FOR_7, to: "approved" });
    expect(w.state(8)).toBe("approved");
    expect(w.attempts(8)).toEqual([]);
    await approveAll(7);
    await finish(7);
    expect(await claim()).toHaveProperty("attempt");
  });
});

describe("tickets that can never start", () => {
  it("in a circle of two, approved at once, both go to the user with the reason", async () => {
    w.github.issues = [ticket(7, "#8"), ticket(8, "#7"), ticket(9)];
    await w.sync();
    await approveAll(7, 8, 9);
    await expectStuck(7, "it waits for #8, which waits for #7 again, so neither can start");
    await expectStuck(8, "it waits for #7, which waits for #8 again, so neither can start");
    expect(startedRuns()).toEqual([9]);
  });

  it("in a circle of three, with the others not approved yet", async () => {
    w.github.issues = [ticket(7, "#8"), ticket(8, "#9"), ticket(9, "#7")];
    await w.sync();
    await approveAll(7);
    const way = "it waits for #8, which waits for #9, which waits for #7 again";
    await expectStuck(7, `${way}, so none of them can start`);
  });

  it("waiting for itself, also when Run asks", async () => {
    w.github.issues = [ticket(7, "#7")];
    await w.sync();
    await w.approve(7, {});
    const { status, body } = await w.run(7);
    expect(status).toBe(409);
    expect(body.error).toContain("#7 went to you: it waits for itself");
    await expectStuck(7, "it waits for itself");
  });

  it.each([
    [
      "closed without being merged",
      [ticket(12, "none", { state: "CLOSED" })],
      "was closed without being merged",
    ],
    ["that doesn't exist", [], "doesn't exist"],
  ])("waiting for one %s", async (_, others, why) => {
    w.github.issues = [ticket(7), ticket(8, "#12"), ...others];
    await w.sync();
    await approveAll(8);
    await expectStuck(8, `it waits for #12, which ${why}`);
  });

  it("waiting for one that is closed while it waits", async () => {
    await approveAll(8);
    w.github.issues = [ticket(7, "none", { state: "CLOSED" }), ticket(8, "#7")];
    await w.sync();
    w.pass(5 * MINUTE);
    await w.poll();
    await expectStuck(8, "it waits for #7, which was closed without being merged");
  });

  it("but not in a circle through one whose issue is closed, though GitHub wasn't asked", async () => {
    w.github.issues = [ticket(7, "#8"), ticket(8, "#9"), ticket(9, "#7")];
    await w.sync();
    w.github.issues = [ticket(7, "#8"), ticket(8, "#9"), ticket(9, "#7", { state: "CLOSED" })];
    await w.sync();
    await approveAll(7);
    const start = { why: WAITS_FOR_7.replace("#7", "#8") };
    expect(await w.shown(7)).toMatchObject({ state: "approved", start });
  });

  it("waiting for something iStack can't read", async () => {
    w.github.issues = [ticket(8, "the new sign-in page")];
    await w.sync();
    await approveAll(8);
    const what = 'iStack can\'t tell which tickets it waits for from "the new sign-in page"';
    await expectStuck(8, what);
  });

  it("start once the user has corrected the issue and said yes again", async () => {
    w.github.issues = [ticket(7, "#7")];
    await w.sync();
    await approveAll(7);
    w.github.issues = [ticket(7, "none")];
    await w.post(ROUTES.conductorRequeue, { repo: REPO, number: 7 });
    await w.sync();
    await approveAll(7);
    expect(startedRuns()).toEqual([7]);
  });
});

describe("a ticket waiting for a stuck one", () => {
  it("says so, however far down it is, and goes on waiting", async () => {
    w.github.issues = [ticket(7, "#7"), ticket(8, "#7"), ticket(9, "#8")];
    await w.sync();
    await approveAll(7, 8, 9);
    await w.poll();
    const then = "it starts by itself once that has merged";
    expect(await w.shown(8)).toMatchObject({
      state: "approved",
      start: { why: `waiting for #7; #7 is stuck and needs you; ${then}` },
    });
    expect((await w.shown(9)).start?.why).toBe(
      `waiting for #8; #8 is held up by #7, which is stuck and needs you; ${then}`,
    );
    expect(startedRuns()).toEqual([]);
  });

  it("says so of a circle nobody has approved yet", async () => {
    w.github.issues = [ticket(7, "#8"), ticket(8, "#7"), ticket(9, "#8")];
    await w.sync();
    await approveAll(9);
    expect((await w.shown(9)).start?.why).toContain("waiting for #8; #8 is stuck and needs you");
  });
});

describe("a ticket waiting for work done outside iStack", () => {
  /** #12 on GitHub is a PR, or an issue no ticket is made of. */
  const outside = (state: string) => ({ ...issue(12, []), state }) as unknown as RunIssue;

  it("waits while it is open, and asks GitHub again only every few minutes", async () => {
    w.github.issues = [ticket(8, "#12"), outside("OPEN")];
    await w.sync();
    await approveAll(8);
    expect((await w.shown(8)).start?.why).toBe(WAITS_FOR_7.replace("#7", "#12"));
    const asked: string[][] = [];
    w.github.before = async (args) => void asked.push(args);
    w.github.issues = [ticket(8, "#12"), outside("MERGED")];
    for (let look = 0; look < 3; look++) await w.poll();
    expect(asked).toEqual([]);
    expect(startedRuns()).toEqual([]);
    w.pass(5 * MINUTE);
    await w.poll();
    expect(startedRuns()).toEqual([8]);
  });

  it("starts at once when a sync shows that something changed", async () => {
    await approveAll(8);
    w.github.issues = [{ ...ticket(7), state: "MERGED" as "CLOSED" }, ticket(8, "#7")];
    w.pass(1_000);
    await w.poll();
    expect(startedRuns()).toEqual([]);
    w.inStore((store) => {
      const { state, created_at, updated_at, ...facts } = store.ticket(REPO, 7) as Ticket;
      store.upsert({ ...facts, github: "closed" }, w.clock.now);
    });
    await w.poll();
    expect(startedRuns()).toEqual([8]);
  });

  it.each([
    ["and a sync saw it", true],
    ["and no sync has seen it", false],
  ])("waits again when that work was undone %s", async (_, synced) => {
    const others = [ticket(8, "#7"), ticket(9, "#7")];
    w.github.issues = [ticket(7), ...others];
    await w.sync();
    w.github.issues = [ticket(7, "none", { state: "MERGED" as "CLOSED" }), ...others];
    await approveAll(8);
    if (synced) await w.sync();
    expect(startedRuns()).toEqual([8]);
    w.github.issues = [ticket(7), ...others]; // reverted, and its issue reopened
    if (synced) await w.sync();
    w.pass(60 * MINUTE);
    await approveAll(9);
    expect(startedRuns()).toEqual([8]);
    expect((await w.shown(9)).start?.why).toBe(WAITS_FOR_7);
  });

  it("asks about it once for all that wait for it, a few tickets at a time", async () => {
    const waiting = Array.from({ length: 12 }, (_, i) => 20 + i);
    w.github.issues = [ticket(7), ...waiting.map((number) => ticket(number, "#7"))];
    await w.sync();
    for (const number of waiting) await w.approve(number);
    let going = 0;
    let most = 0;
    const asked: string[] = [];
    w.github.before = async (args) => {
      if (args[1] === "view") asked.push(args[2] as string);
      most = Math.max(most, ++going);
      for (let turn = 0; turn < 20; turn++) await nextTurn();
      going--;
    };
    w.pass(UNDO_MS);
    await w.poll();
    expect(asked.filter((number) => number === "7")).toHaveLength(1);
    expect(most).toBe(4);
    for (const number of waiting)
      expect(w.inStore((store) => store.start(REPO, number)?.why)).toBe(WAITS_FOR_7);
  });

  it("keeps trying when GitHub can't be reached, saying why", async () => {
    w.github.before = async (args) => {
      if (args[2] === "7") throw new Error("gh is offline");
    };
    await approveAll(8);
    expect((await w.shown(8)).start).toMatchObject({ state: "retrying", why: "gh is offline" });
    w.github.before = async () => {};
    w.pass(MINUTE);
    await w.poll();
    expect((await w.shown(8)).start?.why).toBe(WAITS_FOR_7);
  });
});

/** Has GitHub answer about issue 7 only once the test says so, and keeps which issues it was asked. */
function slowGitHub() {
  let answer = () => {};
  const slow = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const asked: string[] = [];
  w.github.before = async (args) => {
    if (args[1] === "view") asked.push(args[2] as string);
    if (args[2] === "7") await slow;
  };
  return { answer, asked };
}

describe("a ticket that waits for nothing", () => {
  it("starts beside any that wait, and they take no slot", async () => {
    w.github.issues = [ticket(7, "#9"), ticket(8, "#9"), ticket(9), ticket(10)];
    await w.sync();
    await approveAll(7, 8, 9, 10);
    expect(startedRuns()).toEqual([9, 10]);
    expect((await w.shown(7)).start?.state).toBe("ticket");
  });

  it("isn't held up while GitHub is slow to answer about what another waits for", async () => {
    const { answer } = slowGitHub();
    await w.approve(8);
    await w.approve(9);
    w.pass(UNDO_MS);
    await w.starts.poll(); // not `w.poll`, which waits for GitHub's answer too
    expect([w.state(8), w.state(9)]).toEqual(["approved", "running"]);
    answer();
    await w.starts.idle();
    expect(startedRuns()).toEqual([9]);
  });
});

describe("a start GitHub is slow to answer for", () => {
  it("is tried once, however often the watch looks meanwhile", async () => {
    const { answer, asked } = slowGitHub();
    await w.approve(8);
    w.pass(UNDO_MS);
    for (let look = 0; look < 4; look++) {
      await w.starts.poll();
      w.pass(1_000);
    }
    answer();
    await w.starts.idle();
    expect(asked).toEqual(["8", "7"]);
  });
});

describe("a store saved before tickets waited for each other", () => {
  it("opens, and its approved ticket waits from then on", async () => {
    await w.approve(8);
    // As it was left: no table of what GitHub said, and an approval from before its text was kept.
    const old = new DatabaseSync(w.file("conductor.db"));
    old.exec("DROP TABLE IF EXISTS awaited; UPDATE bodies SET approved_text = NULL, text = NULL");
    old.close();
    w.pass(UNDO_MS);
    await w.poll();
    expect((await w.shown(8)).start?.why).toBe(WAITS_FOR_7);
    expect(startedRuns()).toEqual([]);
  });
});
