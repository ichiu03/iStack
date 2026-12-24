// The user's one yes covers a ticket's next tries: a try that failed starts the next by itself, at the
// ticket's own budget, within every limit; two failed tries at most, then one last look that changes
// nothing, then the user; and an engine that stops anywhere neither loses the next try nor starts it
// twice. The clock is the test's, and every look at the starts is asked for.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import { issue } from "../../test-support/github-fake.ts";
import { type OneOwnerWorld, oneOwnerWorld } from "../../test-support/one-owner-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, type RunIssue } from "../../test-support/worker-fake.ts";
import { ROUTES, UNDO_MS } from "../src/api.ts";

const REPO = "owner/repo";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const seven = { repo: REPO, number: 7 };

describe("a try that failed", () => {
  let w: StartsWorld;
  beforeEach(async () => {
    const tickets = [7, 8, 9].map((number) => issue(number, DOCS_TICKET));
    w = await startsWorld(...tickets);
  });
  afterEach(() => w.close());

  const started = () => w.runs.map(({ context }) => context.attempt.number);
  const later = async (ms = HOUR) => {
    w.pass(ms);
    await w.poll();
  };
  /** After its second try #7 is the user's, and no last look starts. */
  const endsWithTheUser = async () => {
    await later();
    expect([w.state(7), started()]).toEqual(["needs_user", [7, 7]]);
  };
  /** #7's first try failed, and its second goes on. */
  const secondTry = async () => {
    await w.start(7);
    await w.end(7, "it broke");
    await later();
  };

  it("starts the next one by itself, once, by the same agent at the ticket's own budget", async () => {
    await w.start(7);
    await w.end(7, "it broke");
    await w.poll();
    await w.poll();
    expect(w.state(7)).toBe("running");
    const [first, second, ...more] = w.attempts(7);
    expect(more).toEqual([]);
    const terms = ({ agent, model, minutes, usd_budget } = first) => ({
      ...{ agent, model, minutes, usd_budget },
    });
    expect(terms(second)).toEqual(terms(first));
    expect(await w.shown(7)).toMatchObject({ again: { try: 2, most: 2 }, start: null });
  });

  it("waits for a free slot, behind who came first", async () => {
    await w.start(7);
    await w.start(8);
    await w.approve(9);
    w.pass(UNDO_MS);
    await w.poll();
    await w.end(7, "it broke");
    await w.poll();
    await w.poll();
    expect(started()).toEqual([7, 8, 9]);
    expect(await w.shown(7)).toMatchObject({ state: "approved", start: { state: "slot" } });
    await w.end(8);
    await w.poll();
    expect(started()).toEqual([7, 8, 9, 7]);
  });

  it("waits for tomorrow once the day's limit is reached", async () => {
    await w.start(7);
    await w.end(7, "it broke");
    const db = new DatabaseSync(w.file("conductor.db"));
    db.exec("UPDATE attempts SET usd = 1000");
    db.close();
    await later(MINUTE);
    expect(started()).toEqual([7]);
    expect(await w.shown(7)).toMatchObject({ start: { state: "daily_limit" } });
    await later(24 * HOUR);
    expect(started()).toEqual([7, 7]);
  });

  it.each([
    ["while the next one ran", later, [7, 7]],
    ["between two tries", async () => {}, [7]],
  ])("doesn't once the user pressed Stop %s", async (_, before, runs) => {
    await w.start(7);
    await w.end(7, "it broke");
    await before();
    expect(await w.post(ROUTES.conductorStop, seven)).toMatchObject({
      ...{ status: 200, body: { state: "awaiting_approval" } },
    });
    await later();
    expect(started()).toEqual(runs);
  });

  it("twice gets a last look that goes to the user, even from an adapter that hands in a PR", async () => {
    await w.start(7);
    for (const _ of ["its first", "its second"]) {
      await w.end(7, "it broke");
      await later();
    }
    await w.end(7); // which this adapter answers with a PR
    expect(w.attempts(7).at(-1)).toMatchObject({ outcome: "looked", pr: null });
    expect(w.state(7)).toBe("needs_user");
  });

  it.each<[string, () => unknown, [string, number[]]]>([
    [
      "waits for the user, as a high-risk ticket's first run only plans it",
      () => change(issue(7, [...DOCS_TICKET.slice(0, 2), "risk:high", "size:S"])),
      ["awaiting_approval", [7]],
    ],
    [
      "starts the next one on the one yes, with no PR yet, when its ticket is not to be undone",
      () => change({ body: "### Goal\nMove it.\n\nDoor: one-way\n" }),
      ["running", [7, 7]],
    ],
  ])("%s", async (_, act, then) => {
    act();
    await w.sync();
    await w.start(7);
    await w.end(7, "it broke");
    await w.poll();
    expect([w.state(7), started()]).toEqual(then);
  });

  it("goes to the user at once when its PR holds a secret, however many tries it had", async () => {
    const secret = "its PR #107 holds what looks like a secret: a GitHub token";
    await w.start(7);
    await w.end(7, secret);
    await later();
    expect(await w.shown(7)).toMatchObject({
      state: "awaiting_approval",
      yes_again: expect.stringMatching(/looks like a password or a key, so replace that one/),
    });
    await w.start(7);
    await w.end(7, secret);
    await endsWithTheUser();
  });

  it("doesn't when Stop came just as the next one ended in another iStack", async () => {
    await secondTry();
    const stopRun = w.runner.stopRun.bind(w.runner);
    vi.spyOn(w.runner, "stopRun").mockImplementationOnce(async (key) => {
      await w.end(7, "it broke");
      return stopRun(key);
    });
    await w.post(ROUTES.conductorStop, seven);
    await endsWithTheUser();
  });

  it("twice goes to the user when they undo its last look", async () => {
    await secondTry();
    await w.end(7, "it broke");
    expect(await w.shown(7)).toMatchObject({ state: "approved", again: { look: true } });
    await w.unapprove(7);
    await endsWithTheUser();
  });

  /** Changes #7's issue on GitHub. */
  const change = (over: Partial<RunIssue>) => {
    const at = w.github.issues.findIndex((one) => one.number === 7);
    w.github.issues.splice(at, 1, { ...(w.github.issues[at] as RunIssue), ...over });
  };
  const off = () => w.send("PUT", `${ROUTES.agents}/claude-code`, { enabled: false });
  const CHANGED = "the ticket or its labels changed since you said yes";

  it.each([
    ["its labels", () => change(issue(7, [...DOCS_TICKET.slice(0, 4), "size:M"]))],
    ["its title", () => change({ title: "Something else" })],
    ["its text", () => change({ body: "Something else" })],
  ])("needs a new yes when what changed while it ran is %s", async (_, act) => {
    await w.start(7);
    act();
    await w.sync();
    await w.end(7, "it broke");
    await later();
    expect(started()).toEqual([7]);
    expect(await w.shown(7)).toMatchObject({ state: "awaiting_approval", yes_again: CHANGED });
  });

  it.each<[string, () => unknown, string]>([
    ["its labels", () => change(issue(7, [...DOCS_TICKET.slice(0, 4), "size:M"])), "changed since"],
    ["its title", () => change({ title: "Something else" }), "changed since you said yes"],
    ["its text", () => change({ body: "Something else" }), "changed since you approved it"],
    ["its agent, now off", off, "claude-code is switched off in settings"],
  ])("needs one when what changed before it started is %s", async (_, act, why) => {
    await w.start(7);
    await w.end(7, "it broke");
    await act();
    await later();
    expect(started()).toEqual([7]);
    const { state, yes_again } = await w.shown(7);
    expect([state, yes_again]).toEqual(["awaiting_approval", expect.stringContaining(why)]);
  });

  it("twice goes to the user, with no last look, when its agent was switched off meanwhile", async () => {
    await secondTry();
    await off();
    await w.end(7, "it broke");
    await endsWithTheUser();
  });

  it("covers what comes after a new yes, for what the ticket says now", async () => {
    await w.start(7);
    change({ title: "Something else" });
    await w.sync();
    await w.end(7, "it broke");
    await w.start(7);
    expect((await w.shown(7)).yes_again).toBeUndefined();
    await w.end(7, "it broke");
    await later();
    expect(started()).toEqual([7, 7, 7]); // its last look too, with no yes in between
  });

  describe("on an engine that stops", () => {
    /** Leaves #7's last run as an engine that is gone had it. */
    const gone = (set = "") => {
      const db = new DatabaseSync(w.file("conductor.db"));
      db.exec(`UPDATE attempts SET owner_pid = ${2 ** 30}, owner_started = 'long ago' ${set}`);
      db.close();
    };

    it("starts once, with two engines on the store", async () => {
      await w.start(7);
      await w.end(7, "it broke");
      const others = [w.newEngine().starts, w.newEngine().starts];
      await Promise.all([w.poll(), ...others.map((starts) => w.poll(starts))]);
      await Promise.all([w.poll(), ...others.map((starts) => w.poll(starts))]);
      expect(w.attempts(7)).toHaveLength(2);
    });

    it("isn't lost when it was only queued", async () => {
      await w.start(7);
      await w.end(7, "it broke");
      await w.poll(w.newEngine().starts);
      expect(w.attempts(7).map(({ outcome }) => outcome)).toEqual(["failed", "running"]);
    });

    it("isn't lost, or done twice, when its run had ended but the ticket hadn't moved on", async () => {
      await w.start(7);
      gone(", outcome = 'failed', ended_at = started_at, reason = 'it broke'");
      const others = [w.newEngine().starts, w.newEngine().starts];
      for (let i = 0; i < 3; i++) await Promise.all(others.map((starts) => w.poll(starts)));
      expect(w.attempts(7).map(({ outcome }) => outcome)).toEqual(["failed", "running"]);
    });

    it("goes on when it had been claimed and its engine is gone, while another still runs", async () => {
      await w.start(7);
      await w.end(7, "it broke");
      await w.poll();
      gone("WHERE attempt = 2");
      const other = w.newEngine().starts;
      for (let i = 0; i < 3; i++) await w.poll(other);
      const ends = w.attempts(7).map(({ outcome }) => outcome);
      expect(ends).toEqual(["failed", "orphaned", "running"]);
      expect((await w.shown(7)).again).toMatchObject({ try: 2, most: 2 }); // no failed try
    });
  });
});

describe("the tries of a ticket", { timeout: 60_000 }, () => {
  let w: OneOwnerWorld;
  const start = async (...plan: Act[]) => {
    w = await oneOwnerWorld(...plan);
    await w.approve();
  };
  afterEach(() => w.close());
  const outcomes = () => w.attempts().map(({ outcome }) => outcome);
  const flagOf = (args: string[], name: string) => args[args.indexOf(name) + 1];

  it("are two, then a last look that can change nothing, then the user's, with what was found", async () => {
    await start("nothing", "nothing", "looks");
    await w.go(5);
    expect(outcomes()).toEqual(["failed", "failed", "looked"]);
    const [, , look] = await w.calls();
    const args = look?.args ?? [];
    // The same agent, in a small budget of its own, with nothing to write with but its answer.
    expect(args).toContain("--resume");
    expect(w.attempts()[2]).toMatchObject({ minutes: 10, usd_budget: 2, pr: null });
    expect(flagOf(args, "--max-budget-usd")).toBe("3.00");
    expect(flagOf(args, "--tools")).toBe("Read,Write,Glob,Grep,Bash");
    const box = flagOf(args, "--add-dir");
    const allowed = args.slice(
      args.indexOf("--allowedTools") + 1,
      args.indexOf("--disallowedTools"),
    );
    const writes = allowed.filter((one) => /^(?:Edit|Write)/.test(one));
    expect(writes).toEqual([`Edit(/${box}/**)`, `Write(/${box}/**)`]);
    expect(allowed.filter((one) => /git (?:add|commit|push|restore)|gh /.test(one))).toEqual([]);
    const { filesystem } = JSON.parse(flagOf(args, "--settings") ?? "").sandbox;
    expect(filesystem.denyWrite).toContain(look?.cwd);
    expect(look?.brief).toContain("Name the one assumption those tries shared");
    // It asked for a pull request all the same, and got none.
    const asked = w.ghCalls.map((call) => call.slice(0, 2).join(" "));
    expect(asked.filter((call) => /^pr (?!list|view|diff)/.test(call))).toEqual([]);
    const { state, last_look, reason, last_try } = await w.shown();
    expect([state, reason]).toEqual(["needs_user", "It failed twice, so it came back to you."]);
    expect(last_look).toEqual({
      tries: Array(2).fill("It ended without handing in any work."),
      found: "Both took the page for generated. It is not.",
    });
    expect(last_try).toMatchObject({ outcome: "failed", failures: 2 });
    // Only the tries are asked for a decision log, so the look isn't said to have left none.
    const logs = w.read((s) => s.decisionLogs(KEY.repo, KEY.number));
    expect(logs.map(({ attempt }) => attempt)).toEqual([1, 2]);
    const labelled = w.ghCalls.filter((call) => call.includes("status:needs-user"));
    expect(labelled).toHaveLength(1);
  });

  it("end at once when the agent says the ticket is wrong, with no last look", async () => {
    await start("nothing", "problem");
    await w.go(4);
    expect(outcomes()).toEqual(["failed", "ticket_problem"]);
    expect(w.state()).toBe("needs_user");
  });

  /** None of its four runs was a failed try, yet the next one waits for a yes. */
  async function waitsAfterFour() {
    expect(w.read((s) => s.failedTries(KEY.repo, KEY.number))).toBe(0);
    expect(await w.shown()).toMatchObject({
      state: "awaiting_approval",
      yes_again: "its work was cut short 4 times, and iStack goes on by itself only 3 times",
    });
  }

  it("don't count what is outside, which waits longer each time, and four times at most", async () => {
    await start("limit", "limit", "limit", "limit", "limit");
    await w.go();
    const waits = [10 * MINUTE, HOUR, 5 * HOUR];
    for (const [i, wait] of waits.entries()) {
      w.pass(wait - 2 * MINUTE);
      await w.go();
      expect(outcomes()).toHaveLength(i + 1); // not yet
      await w.go();
      expect(outcomes()).toHaveLength(i + 2);
    }
    w.pass(24 * HOUR);
    await w.go(2);
    expect(outcomes()).toEqual(Array(4).fill("outside"));
    await waitsAfterFour();
    await w.approve(); // a new yes counts afresh
    await w.go();
    w.pass(10 * MINUTE);
    await w.go();
    expect(outcomes()).toHaveLength(6);
  });

  it("have their last look again when it was cut short", async () => {
    await start("nothing", "nothing", "limit", "looks");
    await w.go(3);
    expect(w.state()).toBe("approved");
    w.pass(10 * MINUTE);
    await w.go(2);
    expect(outcomes()).toEqual(["failed", "failed", "outside", "looked"]);
    expect((await w.shown()).last_look?.found).toContain("Both took the page for generated.");
  });

  it("don't count a crash of Claude Code, saved work or not, and end after four", async () => {
    await start(...Array<Act>(5).fill("crashes"));
    await w.go(6);
    expect(outcomes()).toEqual(Array(4).fill("killed"));
    await waitsAfterFour();
  });

  it("have a last look that is cut short every time end with the user", async () => {
    await start("nothing", "nothing", ...Array<Act>(5).fill("limit"));
    await w.go(2);
    for (let i = 0; i < 6; i++) {
      w.pass(5 * HOUR);
      await w.go();
    }
    expect(outcomes()).toEqual(["failed", "failed", ...Array(4).fill("outside")]);
    expect(w.state()).toBe("needs_user");
  });

  it("have none once the ticket changed: it goes straight to the user", async () => {
    await start("nothing", "nothing", "looks");
    await w.go(2);
    w.github.issue = { ...w.github.issue, title: "Something else" };
    await w.go(2);
    expect(outcomes()).toEqual(["failed", "failed"]);
    const { state, last_look } = await w.shown();
    expect(state).toBe("needs_user");
    expect(last_look).toMatchObject({ found: null });
  });
});
