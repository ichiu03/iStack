// The one-page window's data (C2, C4, C7): each ticket with what it is for, in plain names, in one
// category; the look setting; and the results over HTTP.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { attemptRow, writeLedger } from "../../test-support/ledger-fixtures.ts";
import {
  answer,
  openedWorld,
  PR,
  switchReviews,
  TICKET,
  type World,
} from "../../test-support/review-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, type RunIssue } from "../../test-support/worker-fake.ts";
import { ROUTES, SHIPPED_SHOWN, UNDO_MS } from "../src/api.ts";
import { readBoard } from "../src/conductor/board.ts";
import { routingInput } from "../src/conductor/route.ts";
import { openStore } from "../src/conductor/store.ts";

const BODY = `### Goal
The docs say
what it does.

### Why
<!-- a hint -->
People ask.

- twice a week

### Done criteria
- [ ] The page explains it. Check: \`pnpm test\`
- [ ] It reads well.

### Scope
In: the page.
`;
const BRIEF = {
  goal: "The docs say what it does.",
  reasoning: "People ask.\n\n- twice a week",
  done: [
    { id: "C1", text: "The page explains it.", check: "`pnpm test`" },
    { id: "C2", text: "It reads well.", check: null },
  ],
  text: null,
};

const ticket = (number: number, body: string, labels = DOCS_TICKET): RunIssue => ({
  ...issue(number, labels),
  body,
});

let close = async () => {};
afterEach(() => close());

async function withIssues(...issues: RunIssue[]): Promise<StartsWorld> {
  const w = await startsWorld(...issues);
  close = w.close;
  return w;
}

describe("what a ticket is for", () => {
  it("is its goal, reasoning and done criteria, in plain text", async () => {
    const w = await withIssues(ticket(7, BODY));
    expect((await w.shown(7)).brief).toEqual(BRIEF);
  });

  it("is its own text when it has no such sections, or lacks one", async () => {
    const w = await withIssues(
      ticket(7, "Just do it.\n\nPlease."),
      ticket(8, "### Goal\nIt works.\n\nMore."),
      ticket(9, ""),
    );
    const none = { goal: null, reasoning: null, done: [] };
    expect((await w.shown(7)).brief).toEqual({ ...none, text: "Just do it.\n\nPlease." });
    expect((await w.shown(8)).brief).toEqual({
      ...{ ...none, goal: "It works. More." },
      text: "### Goal\nIt works.\n\nMore.",
    });
    expect((await w.shown(9)).brief).toEqual({ ...none, text: null });
  });

  it("is plain and length capped, since anyone may have written it", async () => {
    const long = "x".repeat(9000);
    const w = await withIssues(
      ticket(
        7,
        `### Goal\nA\u202eB\u001b[31m ${long}\n### Why\n${long}\n### Done criteria\n- ${long}`,
      ),
      { ...ticket(8, `\u202e${long}`), title: "T\u202e\u0007" },
    );
    const { goal, reasoning, done } = (await w.shown(7)).brief;
    expect(goal).toMatch(/^A B \[31m x+…$/);
    expect([goal?.length, reasoning?.length, done[0]?.text.length]).toEqual([4000, 4000, 300]);
    const { title, brief } = await w.shown(8);
    expect(title).toBe("T  ");
    expect(brief.text).toMatch(/^ x+…$/);
    expect(brief.text).toHaveLength(4000);
  });

  it("is the body the user approved, once they have, whatever the issue says since", async () => {
    const w = await withIssues(ticket(7, BODY), ticket(8, BODY));
    await w.approve(7);
    w.github.issues = [7, 8].map((number) => ticket(number, "### Goal\nSomething else."));
    await w.sync();
    expect(await w.shown(7)).toMatchObject({ state: "approved", brief: BRIEF });
    expect((await w.shown(8)).brief.goal).toBe("Something else.");
  });
});

describe(`GET ${ROUTES.conductorBoard}`, () => {
  it("shows each routed ticket once, in one category, and no new one", async () => {
    const numbers = [1, 2, 3, 4, 5];
    const w = await withIssues(...numbers.map((number) => ticket(number, BODY)));
    const agentIs = (enabled: boolean) =>
      w.send("PUT", `${ROUTES.agents}/claude-code`, { enabled });
    await agentIs(false);
    w.github.issues.push(ticket(6, BODY));
    await w.sync();
    await agentIs(true);
    await w.approve(2, {});
    await w.approve(3);
    w.pass(UNDO_MS);
    await w.poll();
    w.github.issues.push(ticket(20, BODY));
    await w.post(ROUTES.conductorSync); // synced, not routed yet
    const { tickets } = await w.board();
    expect(tickets.map((one) => [one.number, one.state, one.category])).toEqual([
      [1, "awaiting_approval", "needs_yes"],
      [2, "approved", "working"],
      [3, "running", "working"],
      [4, "awaiting_approval", "needs_yes"],
      [5, "awaiting_approval", "needs_yes"],
      [6, "needs_user", "needs_yes"],
    ]);
    expect(tickets[5]?.reason).toMatch(/no agent available$/);
    expect(tickets[2]?.run).toMatchObject({ model: "Opus 5.6", attempt: { number: 3 }, ci: null });
  });

  it("names models and agents in plain words, and never an id", async () => {
    const w = await withIssues(ticket(7, BODY), ticket(8, BODY, ["status:triage", "size:M"]));
    const { tickets, choices } = await w.board();
    expect(choices.map(({ id, name }) => [id, name])).toEqual([
      ["claude-opus-5-6", "Opus 5.6"],
      ["claude-fable-5-2", "Fable 5.2"],
    ]);
    expect(tickets[0]?.model).toBe("Opus 5.6");
    expect(tickets[0]?.waiting?.why).toBe(
      "A docs ticket → Opus 5.6, by rule default; docs is one of Claude Code's strengths." +
        " Not Codex: Codex is off in the registry. Not Devin: Devin is off in the registry.",
    );
    for (const { waiting, reason } of tickets) {
      for (const id of ["claude-", "codex", "astra", "sol)", "devin", "/default", "/cheap"]) {
        expect(`${waiting?.why} ${reason}`).not.toContain(id);
      }
    }
  });

  it("names a model or an agent that has left the registry in words too", async () => {
    const w = await withIssues(ticket(7, BODY), ticket(8, BODY));
    const gone = (number: number, agent: string, model: string, reason: string) =>
      w.inStore((store) =>
        store.updateRoute(FAKE_REPO, number, { agent, model, effort: "low", reason }),
      );
    gone(7, "claude-code", "claude-opus-4-1", "docs; reassigned by the user to claude-code/gone");
    gone(8, "old-agent", "old-model-2", "type docs → old-agent/default (rule docs)");
    expect(await w.shown(7)).toMatchObject({
      reason: "docs; reassigned by the user to a Claude Code model no longer listed",
      waiting: { why: expect.stringMatching(/^You picked Opus 4\.1; rule /) },
    });
    expect(await w.shown(8)).toMatchObject({
      reason: "type docs → an Old Agent model no longer listed (rule docs)",
      waiting: { why: expect.stringMatching(/^You picked Old Model 2; rule /) },
    });
    expect((await w.shown(8)).waiting?.why).not.toMatch(/old-agent|\?/);
  });

  it("keeps the last shipped tickets, and counts them all", async () => {
    const w = await withIssues();
    const count = SHIPPED_SHOWN + 2;
    w.inStore((store) => {
      const labels = { type: "docs", risk: "low", size: "S", complexity: "low" };
      for (let number = 1; number <= count; number++) {
        const facts = { repo: FAKE_REPO, number, title: "t", filed_at: "2026-12-01" };
        const at = new Date(Date.UTC(2026, 11, 1, 0, count - number)); // the highest shipped first
        store.upsert({ ...facts, ...labels, github: "closed" }, at);
        for (const to of ["awaiting_approval", "approved", "running", "in_review", "merged"])
          store.setState(FAKE_REPO, number, to as "merged", at);
      }
    });
    const { tickets, shipped } = await w.board();
    expect(shipped).toBe(count);
    expect(tickets.map((one) => one.number)).toEqual(
      Array.from({ length: SHIPPED_SHOWN }, (_, i) => i + 1),
    );
    expect(tickets[0]?.category).toBe("shipped");
  });
});

describe("a ticket in review", { timeout: 60_000 }, () => {
  const inReview = async (on: boolean) => {
    const { w } = await openedWorld([answer("ship")], {
      registry: (text) => switchReviews(text, on),
    });
    close = w.close;
    return w;
  };
  const shown = async (w: World) => {
    const input = await routingInput(w.file("agents.yaml"), w.file("settings"));
    const store = openStore(w.file("conductor.db"));
    try {
      const { tickets } = await readBoard(
        store,
        FAKE_REPO,
        input,
        w.file("agents.yaml"),
        new Date(),
      );
      return tickets.find((one) => one.number === TICKET);
    } finally {
      store.close();
    }
  };

  it("is ready once its review and done check pass, its criteria those of the evidence", async () => {
    const world = await inReview(true);
    expect(await shown(world)).toMatchObject({
      category: "working",
      pr: PR,
      run: { review: null },
    });
    await world.review();
    const ready = await shown(world);
    expect(ready).toMatchObject({
      category: "ready",
      run: { ci: null, review: { verdict: "ship", done: true } },
    });
    const { criteria } = await world.evidence();
    expect(ready?.brief.done).toEqual(criteria.map(({ id, text, check }) => ({ id, text, check })));
    expect(criteria[0]?.proof).toMatchObject([{ kind: "ci", ok: true }]);
  });

  it("is ready with reviews off once CI has finished on the PR's head, passed or not", async () => {
    const world = await inReview(false);
    world.github.ci = "pending";
    await world.review();
    expect(await shown(world)).toMatchObject({ category: "working", run: { ci: null } });
    world.github.ci = "red";
    await world.review();
    const failed = { head: world.github.head, passed: false };
    expect(await shown(world)).toMatchObject({
      category: "ready",
      run: { review: null, ci: failed },
    });
    world.github.ci = "green"; // CI run again
    await world.review();
    expect(await shown(world)).toMatchObject({ category: "ready", run: { ci: { passed: true } } });
    await world.push({ "more.md": "more\n" });
    world.github.ci = "pending";
    await world.review();
    expect(await shown(world)).toMatchObject({ category: "working", run: { ci: null } });
  });

  it("isn't ready from an old PR's CI once a new run has opened another", async () => {
    const world = await inReview(false);
    await world.review();
    expect((await shown(world))?.category).toBe("ready");
    world.github.pr.state = "CLOSED";
    await world.review();
    expect(await shown(world)).toMatchObject({ state: "needs_user", category: "needs_yes" });
    await world.post(ROUTES.conductorRequeue, world.key);
    await world.sync();
    Object.assign(world.github, { ci: "pending" }).pr.state = "OPEN";
    expect(await world.run()).toEqual([200, 200]);
    expect(await shown(world)).toMatchObject({
      ...{ state: "in_review", category: "working" },
      run: { attempt: { attempt: 2 }, ci: null },
    });
  });

  it("keeps no CI result read while the ticket was leaving review", async () => {
    const world = await inReview(false);
    let left = false;
    world.github.fail = (args) => {
      if (left || !/\bruns?\b/.test(args.join(" "))) return;
      left = true;
      world.inStore((store) => store.setState(FAKE_REPO, TICKET, "needs_user", new Date()));
    };
    await world.review();
    expect(left).toBe(true);
    expect(world.inStore((store) => store.ciResult(FAKE_REPO, TICKET))).toBeNull();
  });

  it("with reviews off, says that a conflict stops its checks, but not that CI can't be read", async () => {
    const world = await inReview(false);
    const wait = async () => (await world.inReview())?.review_wait;
    Object.assign(world.github, { ci: "pending" }).pr.mergeable = "CONFLICTING";
    await world.review();
    expect(await wait()).toMatch(/^the PR has conflicts, so CI won't run on it/);
    world.github.pr.mergeable = "MERGEABLE";
    world.github.fail = (args) => {
      if (/\bruns?\b/.test(args.join(" "))) throw new Error("gh is offline");
    };
    await world.review();
    expect(await wait()).toBeNull();
  });

  it("with reviews off, still checks a shipped PR that has conflicts", async () => {
    const world = await inReview(true);
    world.github.fail = (args) => {
      const posted = world.github.comments.length > 0;
      if (posted && args.join(" ").includes("/status")) throw new Error("gh is offline");
    };
    await world.review(); // shipped, but its done check couldn't be read
    expect((await world.inReview())?.review).toMatchObject({ verdict: "ship", done: null });
    world.github.fail = () => {};
    const registry = world.file("agents.yaml");
    await writeFile(registry, switchReviews(await readFile(registry, "utf8"), false));
    Object.assign(world.github, { ci: "pending" }).pr.mergeable = "CONFLICTING";
    await world.review();
    expect((await world.inReview())?.review?.done).toBe(false);
  });

  it("is working again once reviews are switched on", async () => {
    const world = await inReview(false);
    await world.review();
    expect((await shown(world))?.category).toBe("ready");
    const registry = world.file("agents.yaml");
    await writeFile(registry, switchReviews(await readFile(registry, "utf8"), true));
    expect((await shown(world))?.category).toBe("working");
    await world.review();
    expect((await shown(world))?.run).toMatchObject({ ci: null, review: { verdict: "ship" } });
  });
});

describe("the look and the results over HTTP", () => {
  it("reads and saves the look, keeping other lines, Midnight when unset or invalid", async () => {
    const w = await withIssues();
    const look = () => w.get(ROUTES.look);
    expect(await look()).toEqual({ look: "midnight" });
    await writeFile(w.file("settings"), "voice=on\nlook=disco\n");
    expect(await look()).toEqual({ look: "midnight" });
    const put = await w.send("PUT", ROUTES.look, { look: "arcade" });
    expect(put).toEqual({ status: 200, body: { look: "arcade" } });
    expect(await look()).toEqual({ look: "arcade" });
    expect(await readFile(w.file("settings"), "utf8")).toBe("voice=on\nlook=arcade\n");
    const bad = await w.send("PUT", ROUTES.look, { look: "disco" });
    expect(bad).toEqual({ status: 400, body: { error: "look must be arcade, kitchen, midnight" } });
    expect(await look()).toEqual({ look: "arcade" });
  });

  it("serves the ledger's results for a window", async () => {
    const w = await withIssues();
    const ended_at = new Date().toISOString();
    await writeLedger(w.file("ledger.jsonl"), [attemptRow({ usd: 3, ended_at })]);
    expect(await w.get(`${ROUTES.ledgerResults}?window=7d`)).toMatchObject({
      window: "7d",
      current: { shipped: 1, usd_per_shipped: 3, undone_rate: 0, review_minutes: "unknown" },
      previous: { shipped: 0 },
    });
    expect(await w.get(`${ROUTES.ledgerResults}?window=1y`)).toEqual({
      error: "window must be 7d, 30d, all",
    });
  });
});
