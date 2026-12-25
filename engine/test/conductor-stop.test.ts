// The user's Stop on a run (ROUTES.conductorStop), and what the board says of a ticket whose last run
// opened no pull request. The worker here is held until a test ends it; the e2e tests stop a real
// process (e2e/failed-and-stop.spec.ts).
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { type Attempt, type CatchUp, ROUTES, UNDO_MS } from "../src/api.ts";
import { plainReason } from "../src/conductor/last-try.ts";

const REPO = "owner/repo";

let w: StartsWorld;
beforeEach(async () => {
  w = await startsWorld(issue(7, DOCS_TICKET), issue(8, DOCS_TICKET));
});
afterEach(() => w.close());

/** What a run says of itself when its PR can't be opened: a command, with a path of this Mac. */
const RAW =
  "couldn't open its PR: Command failed: gh pr create --body-file /Users/someone/runs/x.pr-body.md";
const NO_AGENT = "No agent can take it now.";

/** Changes #7's labels on GitHub, as the engine learns at its next look. */
const relabel = async (labels: string[]) => {
  w.github.issues.splice(0, 1, issue(7, labels));
  await w.sync();
};
const UNSIZED = DOCS_TICKET.filter((label) => !label.startsWith("size:"));
const TOO_BIG: [string, string[], string] = [
  "it is too big by now",
  [...UNSIZED, "size:L"],
  "Its size label stops it: take that off on GitHub and try again, unless it holds more than one result.",
];

const agentOff = async () => {
  const off = await w.send("PUT", `${ROUTES.agents}/claude-code`, { enabled: false });
  expect(off.status).toBe(200);
};

const stop = (number: number, repo = REPO) => w.post(ROUTES.conductorStop, { repo, number });

/** Looks for what is due, a good while later: a ticket's next try starts by itself. */
const later = async () => {
  w.pass(3_600_000);
  await w.poll();
};

/** Has #7's two tries and its last look fail, after the user's one yes. */
async function useUp() {
  await start(7);
  for (const goesOn of [true, true, false]) {
    await w.end(7, "it crashed");
    if (goesOn) await later();
  }
}

async function start(number: number) {
  expect((await w.approve(number)).status).toBe(200);
  w.pass(UNDO_MS);
  await w.poll();
  expect(w.state(number)).toBe("running");
}

/** What a report says waits of ticket 7; 8 waits for its first yes throughout. */
const sevens = (body: { report: CatchUp }) =>
  body.report.waiting.filter(({ number }) => number === 7);

describe("the user's Stop", () => {
  it("ends the run, keeps its cost, pushes nothing and gives the ticket back", async () => {
    await start(7);
    const stopped = await stop(7);
    expect(stopped).toMatchObject({ status: 200, body: { state: "awaiting_approval" } });
    expect(w.attempts(7)).toMatchObject([
      { outcome: "stopped", reason: "you stopped it", pr: null, usd: 1 },
    ]);
    const shown = await w.shown(7);
    expect(shown.last_try).toMatchObject({ outcome: "stopped", failures: 0, usd: 1 });
    expect(shown.last_try?.why).toBe("You stopped it.");
  });

  it("doesn't start again by itself, and never counts as a failure", async () => {
    for (let n = 1; n <= 3; n++) {
      await start(7);
      await stop(7);
      w.pass(3_600_000);
      await w.poll();
      expect(w.runs).toHaveLength(n);
    }
    expect(w.state(7)).toBe("awaiting_approval"); // two failures would have sent it to the user
    expect(w.inStore((store) => store.failedAttempts(REPO, 7))).toBe(0);
    expect((await w.shown(7)).route?.effort).toBe("medium"); // nor is it retried any harder
  });

  it("is still said to be the user's when no agent can take the ticket again", async () => {
    await start(7);
    await agentOff();
    expect(await stop(7)).toMatchObject({ status: 200, body: { state: "needs_user" } });
    expect(await w.shown(7)).toMatchObject({
      reason: NO_AGENT,
      last_try: { outcome: "stopped", failures: 0, why: "You stopped it.", usd: 1 },
    });
    const { body } = await w.post(ROUTES.catchUp);
    expect(sevens(body)).toMatchObject([
      { number: 7, for: "stopped", why: `${NO_AGENT} You stopped it.` },
    ]);
    expect(body.report.stuck).toEqual([]);
  });

  it.each([TOO_BIG])(
    "says what is to be done when the ticket can't run again as %s",
    async (_, labels, reason) => {
      await start(7);
      await relabel(labels);
      expect(await stop(7)).toMatchObject({ status: 200, body: { state: "needs_user" } });
      expect(await w.shown(7)).toMatchObject({ reason, last_try: { why: "You stopped it." } });
      const { body } = await w.post(ROUTES.catchUp);
      expect(sevens(body)).toMatchObject([
        { number: 7, for: "stopped", why: `${reason} You stopped it.` },
      ]);
    },
  );

  it("gives back a ticket that lost its size, to run as a medium one", async () => {
    await start(7);
    await relabel(UNSIZED);
    expect(await stop(7)).toMatchObject({ status: 200, body: { state: "awaiting_approval" } });
    expect((await w.shown(7)).route).toMatchObject({ minutes: null, usd: null });
  });

  it("takes a second press, and is refused once nothing runs", async () => {
    await start(7);
    const both = await Promise.all([stop(7), stop(7)]);
    expect(both.map(({ status, body }) => [status, body.state])).toEqual([
      [200, "awaiting_approval"],
      [200, "awaiting_approval"],
    ]);
    expect(w.attempts(7)).toHaveLength(1);
    expect(await stop(7)).toMatchObject({ status: 409 });
    expect(await stop(99)).toMatchObject({ status: 404 });
    expect(await stop(7, "other/repo")).toMatchObject({ status: 400 });
  });

  it("just before the worker starts means it never does", async () => {
    w.inStore((store) => store.approveBody(REPO, 7));
    const { runner } = w;
    // Claimed, as a launch leaves it, and handed to `start` in the same turn as the stop.
    await start(8);
    const attempt = { ...w.attempts(8)[0], number: 7, attempt: 1 } as Attempt;
    w.inStore((store) => {
      const { pid, ended_at, outcome, reason, pr, usd, ...fresh } = attempt;
      store.startAttempt(fresh);
      store.setState(REPO, 7, "approved", new Date());
      store.setState(REPO, 7, "running", new Date());
    });
    const stopping = runner.stopRun({ repo: REPO, number: 7 });
    const ticket = w.inStore((store) => store.routedTicket(REPO, 7));
    if (!ticket) throw new Error("no #7");
    await runner.start(attempt, ticket, "");
    expect(await stopping).toBe(true);
    expect(w.runs.map(({ context }) => context.attempt.number)).toEqual([8]);
    expect(w.attempts(7)).toMatchObject([{ outcome: "stopped", pr: null }]);
    expect(w.state(7)).toBe("awaiting_approval");
  });

  it("while the run hands in its work lets that end, and gives the user the ticket with its pull request", async () => {
    await start(7);
    let stopping: ReturnType<typeof stop> | undefined;
    // GitHub is asked to show the pull request only once the run has handed it in.
    w.github.before = async (args) => {
      if (args[0] !== "pr" || stopping) return;
      stopping = stop(7);
      await new Promise((done) => setTimeout(done, 50));
    };
    await w.end(7);
    expect(stopping).toBeDefined();
    expect(await stopping).toMatchObject({ status: 200, body: { state: "needs_user" } });
    expect(w.attempts(7)).toMatchObject([{ outcome: "pr", pr: 107 }]);
    expect((await w.shown(7)).reason).toBe("you stopped it as it handed in PR #107");
  });
});

/** Fails #7's run after its size changed, so that its next try needs a new yes. */
async function failAsChanged() {
  await relabel([...UNSIZED, "size:M"]);
  await w.end(7, "it crashed");
}

describe("a ticket whose last run failed", () => {
  it.each([
    ["it ended without asking for a PR", "It ended without handing in any work."],
    [
      "it ended without asking for a PR; denied: Bash gh pr view",
      "It tried something it isn't allowed to do.",
    ],
    // One denied `ls` isn't why a run crashed.
    ["claude exited with 1; denied: Bash ls /", "It ended with an error."],
    ["the run ended in an error (success); denied: Bash ls /", "It ended with an error."],
    [
      "couldn't check its PR #107 for secrets: Command failed: gh pr diff 107",
      "Its pull request is open, but iStack couldn't check it for passwords and keys.",
    ],
    [
      "its PR #107 holds what looks like a secret: a GitHub token",
      "What it wrote holds something that looks like a password or a key.",
    ],
    [RAW, "Its work couldn't be handed in on GitHub."],
    [
      "couldn't open its PR: it asked for a PR but committed nothing",
      "It ended without handing in any work.",
    ],
    [
      "couldn't push to PR #107: it asked for a PR but committed nothing; denied: Bash ls /",
      "It ended without handing in any work.",
    ],
    ["Command failed: gh issue view 854 --json body", "It ended with an error."],
  ])("says why in a sentence, not in the run's own words: %s", async (reason, why) => {
    await start(7);
    await w.end(7, reason);
    const { again, last_try, state } = await w.shown(7);
    const { body } = await w.post(ROUTES.catchUp);
    // Told once: where it waits, or else as what went wrong while iStack goes on.
    if (/^its PR #107 holds/.test(reason)) {
      expect([state, last_try?.why]).toEqual(["awaiting_approval", why]); // the user's to put right
      const said = `${why} It didn't go on by itself: ${(await w.shown(7)).yes_again}.`;
      expect(sevens(body)).toMatchObject([{ number: 7, for: "yes", again: true, why: said }]);
      expect(body.report.stuck).toEqual([]);
    } else {
      expect(state).toBe("approved");
      expect(again).toEqual({ try: 2, most: 2, why, same: null });
      expect(sevens(body)).toEqual([]);
      expect(body.report.stuck).toMatchObject([{ number: 7, why: `Opus 5.6: ${why}` }]);
    }
  });

  it("says so, and none of the run's own words, when no agent can take it again", async () => {
    await start(7);
    await agentOff();
    await w.end(7, RAW);
    const { state, reason, last_try } = await w.shown(7);
    expect({ state, reason }).toEqual({ state: "needs_user", reason: NO_AGENT });
    const why = "Its work couldn't be handed in on GitHub.";
    expect(last_try).toMatchObject({ outcome: "failed", failures: 1, why, usd: 1 });
    expect(last_try?.log).toBe(w.attempts(7)[0]?.log);
    const { body } = await w.post(ROUTES.catchUp);
    expect(sevens(body)).toMatchObject([{ number: 7, for: "stopped", why: `${NO_AGENT} ${why}` }]);
    expect(JSON.stringify(body)).not.toMatch(/Command failed|pr-body|\/Users/);
  });

  it("says that it is too big by now, and none of the run's own words", async () => {
    const [, labels, reason] = TOO_BIG;
    await start(7);
    await relabel(labels);
    await w.end(7, RAW);
    const why = "Its work couldn't be handed in on GitHub.";
    expect(await w.shown(7)).toMatchObject({ state: "needs_user", reason, last_try: { why } });
  });

  it("says so when no rule matches it by now", () => {
    // The repo's own rules end with one that matches any ticket, so no run here gets to this.
    const reason = `retry after attempt 1 failed: ${RAW}; no routing rule matches`;
    expect(plainReason({ agent: null, reason })).toBe("No routing rule says who takes it now.");
  });

  it.each([
    "type docs, size S → codex/cheap (rule small-mechanical-to-cheap); effort high (retry)",
    "complexity high → claude-code/default (rule hard); effort high (retry, already high)",
    "type docs, complexity low → claude-code/default (rule easy); effort medium (retry, one step up from low)",
  ])("is another try by any rule, also one the registry no longer has: %s", (routed) => {
    const reason = `retry after attempt 1 failed: ${RAW}; ${routed}`;
    expect(plainReason({ agent: "claude-code", reason })).toBe(`Another try: ${routed}`);
  });

  it("is another try by itself, by the same rule, with none of the run's own words", async () => {
    // The run's own words may look like the engine's on the route: only the last of those count.
    const raw = `${RAW}; size S → /Users/someone; no routing rule matches`;
    await start(7);
    await w.end(7, raw);
    const reasons: Record<string, string | null> = {};
    const note = async () => {
      const { state, reason } = await w.shown(7);
      reasons[state] = reason;
    };
    await note();
    await later();
    await note();
    await w.end(7);
    await note();
    const again = expect.stringMatching(
      /^Another try: any ticket → Opus 5\.6 \(rule default\)(?!.*(?:Command failed|\/Users|attempt))/,
    );
    expect(reasons).toEqual({ approved: again, running: again, in_review: again });
  });

  it("comes back to the user after the last one it may have, until they try again", async () => {
    await useUp();
    expect(await w.shown(7)).toMatchObject({
      ...{ state: "needs_user", reason: "It failed twice, so it came back to you." },
      last_try: { failures: 2, why: "It ended with an error." },
    });
    await w.post(ROUTES.conductorRequeue, { repo: REPO, number: 7 });
    await w.sync();
    expect(await w.shown(7)).not.toHaveProperty("last_try");
  });

  it.each([
    ["failed", failAsChanged],
    ["was stopped", () => stop(7)],
  ])("that %s is as it was once Send back is undone", async (_, ends) => {
    await start(7);
    await ends();
    await w.post(ROUTES.conductorEffort, { repo: REPO, number: 7, effort: "medium" });
    const kept = async () => {
      const { state, route, last_try, waiting } = await w.shown(7);
      return { state, route, last_try, version: waiting?.version };
    };
    const before = await kept();
    expect(before.last_try).toBeDefined();
    const key = { repo: REPO, number: 7 };
    await w.post(ROUTES.conductorSendBack, key);
    expect(await w.shown(7)).toMatchObject({ state: "needs_user", sent_back: true });
    const { body } = await w.post(ROUTES.catchUp);
    // The user did it: nothing went wrong, and it is theirs to say what to change.
    expect(sevens(body)).toMatchObject([{ number: 7, for: "sent_back", why: null }]);
    expect(body.report.stuck).toEqual([]);
    const undone = await w.post(ROUTES.conductorRequeue, { ...key, undo: true });
    expect(undone).toMatchObject({ status: 200, body: { state: "awaiting_approval" } });
    await w.sync();
    expect(await kept()).toEqual(before);
  });

  it("is routed anew when its labels changed before Send back was undone", async () => {
    const key = { repo: REPO, number: 7 };
    await w.post(ROUTES.conductorEffort, { ...key, effort: "high" });
    await w.post(ROUTES.conductorSendBack, key);
    await relabel([...UNSIZED, "size:M"]);
    await w.post(ROUTES.conductorRequeue, { ...key, undo: true });
    await w.sync();
    const { state, route } = await w.shown(7);
    expect(state).toBe("awaiting_approval");
    expect(route?.reason).not.toContain("set by the user");
  });

  it("is routed anew when Send back is undone and no route was kept for it", async () => {
    const key = { repo: REPO, number: 7 };
    const { route: first } = await w.shown(7);
    await w.post(ROUTES.conductorEffort, { ...key, effort: "high" });
    await w.post(ROUTES.conductorSendBack, key);
    const db = new DatabaseSync(w.file("conductor.db"));
    const { changes } = db.prepare("DELETE FROM sent_back WHERE number = 7").run();
    db.close();
    expect(Number(changes)).toBe(1);
    const undone = await w.post(ROUTES.conductorRequeue, { ...key, undo: true });
    expect(undone).toMatchObject({ status: 200, body: { state: "new", route: null } });
    await w.sync();
    const { state, route } = await w.shown(7);
    expect(state).toBe("awaiting_approval");
    expect(route).toMatchObject({ effort: first?.effort, reason: first?.reason });
  });

  it("has no Send back to undo when it came back by itself, though it was sent back before", async () => {
    const key = { repo: REPO, number: 7 };
    await w.post(ROUTES.conductorSendBack, key);
    await w.post(ROUTES.conductorRequeue, { ...key, undo: true }); // leaves the route it kept
    await useUp();
    const stored = () =>
      w.inStore((store) => [store.ticket(REPO, 7), store.failedAttempts(REPO, 7)] as const);
    const before = stored();
    expect(before).toMatchObject([{ state: "needs_user" }, 2]);
    const refused = await w.post(ROUTES.conductorRequeue, { ...key, undo: true });
    expect(refused.status).toBe(409);
    expect(stored()).toEqual(before);
  });

  it("is said to have failed in the report of what the user missed, once it waits for them", async () => {
    await start(7);
    await failAsChanged();
    const { body } = await w.post(ROUTES.catchUp);
    const waits = body.report.waiting.find((one: { number: number }) => one.number === 7);
    const why =
      "It ended with an error. It didn't go on by itself: the ticket or its labels changed since you said yes.";
    expect(waits).toMatchObject({ for: "yes", again: true, why });
  });

  it("is one that waits for its first yes before that, and says nothing of a run", async () => {
    expect(await w.shown(7)).not.toHaveProperty("last_try");
  });
});
