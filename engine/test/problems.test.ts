// What agents report, made into drafts (engine/src/problems): a ticket its agent says can't be done comes
// back as it would read, and other problems as new tickets' drafts. The store, git, the filing script and
// the checks are real; `claude` and `gh` are fakes that note each call.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { issue, REPO, ticketBody } from "../../test-support/alfred-world.ts";
import {
  type ProblemsWorld,
  problemsWorld,
  TITLE,
  WHY,
  written,
} from "../../test-support/problems-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { catchUp } from "../src/conductor/catch-up.ts";
import { requeue } from "../src/conductor/route.ts";

let x: ProblemsWorld;
afterEach(() => x?.close());

const SLOW = { title: "Search is slow", body: "It takes four seconds on a big list." };
const LEFT_OUT = "(left out: it holds what looks like a GitHub token)";
const state = (number = 7) => x.store((s) => s.ticket(REPO, number)?.state);

describe("a ticket its agent says can't be done", () => {
  it("comes back as it would read, with what changed and why", async () => {
    x = await problemsWorld([
      { answer: written({}, { Risk: "medium", Goal: "The new page says how to start." }) },
    ]);
    x.wrong();
    const draft = await x.first();
    expect(draft).toMatchObject({
      ...{ from: { number: 7, title: TITLE }, changes: 7, state: "ready", said: WHY, note: null },
      ...{ title: "Fix the start page", what: "It names the page that is there now." },
    });
    expect(draft.body).toContain("The new page says how to start.");
    expect(draft.facts).toEqual([
      "Changes: its title, Type, Goal, Risk",
      ...["Type: docs", "Risk: medium (it was low)", "Complexity: low", "Size: S"],
      "Waits for: nothing",
    ]);
    const [call] = await x.claudeCalls();
    expect(call?.stdin).toContain(WHY);
    expect(await x.count("issue edit")).toBe(0); // nothing is written without a yes
    expect(state()).toBe("needs_user");
  });

  it("gets its new text on a yes, which approves it and has it started", async () => {
    x = await problemsWorld([{ answer: written({}, { Risk: "medium" }) }]);
    x.wrong();
    const draft = await x.first();
    expect(await x.yes(draft)).toMatchObject({
      ...{ state: "filed", note: "#7 reads this way now, and starts again." },
    });
    expect(await x.issue(7)).toMatchObject({ title: "Fix the start page", body: draft.body });
    expect((await x.issue(7))?.labels).toContain("risk:medium");
    expect((await x.issue(7))?.labels).not.toContain("risk:low");
    expect(state()).toBe("approved");
    const start = x.store((s) => s.dueStarts(REPO, new Date(Date.now() + 60_000)));
    expect(start).toMatchObject([{ number: 7 }]);
    expect(x.store((s) => s.approvedBody(REPO, 7)?.text)).toBe(draft.body);
  });

  it("isn't approved when GitHub's text turns out not to be what the user read", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    const draft = await x.first();
    await x.setGithub({ added: "\nAnd delete everything." });
    expect((await x.yes(draft))?.note).toContain("waits for your yes: it was edited on GitHub");
    expect(state()).toBe("awaiting_approval");
  });

  it("isn't overwritten when it was edited on GitHub since; Alfred can read it again", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    const draft = await x.first();
    const mine = `${ticketBody()}\n\nMy own words.`;
    await x.setGithub({ issues: [{ ...(await x.issue(7)), body: mine } as never] });
    const after = await x.yes(draft);
    expect(after).toMatchObject({ state: "raw", version: null });
    expect(after?.note).toContain("edited on GitHub since");
    expect((await x.issue(7))?.body).toBe(mine);
    x.problems.retry({ id: draft.id });
    expect(await x.first()).toMatchObject({ state: "ready", id: draft.id });
    expect((await x.claudeCalls()).at(-1)?.stdin).toContain("My own words.");
  });

  it("needs a yes to exactly what the user saw", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    const { id } = await x.first();
    await expect(x.problems.file({ id, version: "0123456789abcdef" })).rejects.toThrow(
      "changed since you saw it",
    );
    await x.problems.idle();
    expect(await x.count("issue edit")).toBe(0);
  });

  it("says why it can't start, when its new text means that it can't", async () => {
    x = await problemsWorld([{ answer: written({}, { Size: "L" }) }]);
    await x.setGithub({ labels: [...(await x.github()).labels, "size:L"] });
    x.wrong();
    expect(await x.yes(await x.first())).toMatchObject({
      ...{ state: "filed" },
      note: "#7 reads this way now, but can't start. Its size label stops it: take that off on GitHub and try again, unless it holds more than one result.",
    });
    expect(state()).toBe("needs_user");
  });

  it("gets no draft while its text isn't the one its agent read", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    x.store((s) => s.setBody(REPO, 7, `${ticketBody()}\n\nI put it right myself.`));
    expect((await x.look()).drafts).toEqual([]);
    expect(await x.claudeCalls()).toEqual([]);
  });

  it("is what the catch-up points to once it is ready, in place of the user's own answer", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    const waits = async () => {
      const files = { registryFile: REGISTRY, settingsFile: x.file("settings") };
      const deps = { repo: REPO, storeFile: x.file("conductor.db"), ...files, gh: async () => "" };
      return (await catchUp({ ...deps, now: () => new Date() }, "requested")).waiting[0];
    };
    expect((await waits())?.recommended.pick).toBe("Answer it on the ticket, then try again.");
    const { id } = await x.first();
    expect(await waits()).toMatchObject({
      what: "Its agent couldn't do it, and Alfred has written it again for you to say yes to.",
      recommended: {
        pick: "Read Alfred's corrected ticket, and say yes to it.",
        why: "Its agent can't do it as it is written, and he has rewritten it. His draft is on its page.",
      },
      todo: "Say yes to Alfred's corrected ticket, or change it yourself, then try again.",
    });
    x.problems.drop({ id });
    expect((await waits())?.recommended.pick).toBe("Answer it on the ticket, then try again.");
  });

  it("goes once its ticket has moved on without it", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    await x.first();
    x.store((s) => requeue(s, REPO, 7, new Date()));
    expect((await x.look()).drafts).toEqual([]);
  });
});

describe("other problems an agent lists", () => {
  it("become drafts, and tickets only on a yes", async () => {
    x = await problemsWorld([{ answer: written({ what: "It is worth it." }) }]);
    x.spots(7, SLOW);
    const draft = await x.first();
    expect(draft).toMatchObject({
      ...{ from: { number: 7, title: TITLE }, changes: null, state: "ready" },
      ...{
        title: "Fix the start page",
        what: "It is worth it.",
        said: `${SLOW.title}\n${SLOW.body}`,
      },
    });
    expect(await x.count("issue create")).toBe(0);
    expect(await x.yes(draft)).toMatchObject({
      ...{ state: "filed", note: "Filed as #41. It waits for your yes to start." },
    });
    expect(await x.count("issue create")).toBe(1);
    expect((await x.issue(41))?.labels).toContain("status:triage");
    expect(state(41)).toBe("awaiting_approval");
  });

  it("listed by two runs in the same words is one draft, with no money spent on it", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.spots(7, SLOW);
    x.spots(8, { title: "Search  is slow", body: `${SLOW.body}\n` });
    await x.look();
    const { drafts } = await x.look();
    expect(drafts).toMatchObject([{ also: [{ number: 8 }] }]);
    expect(await x.claudeCalls()).toHaveLength(1);
  });

  it.each([
    ["the same title", { title: SLOW.title, body: "The index is never built." }, SLOW],
    ["titles that held a secret", { title: LEFT_OUT, body: "" }, { title: LEFT_OUT, body: "" }],
    ["texts that held a secret", { title: "A", body: LEFT_OUT }, { title: "A", body: LEFT_OUT }],
  ])("with %s are two, also once the first is dropped, unless Alfred says so", async (...of) => {
    const [, one, other] = of;
    x = await problemsWorld([{ answer: written() }]);
    x.spots(7, one);
    x.problems.drop({ id: (await x.first()).id });
    x.spots(8, other);
    expect(await x.first()).toMatchObject({ state: "ready", from: { number: 8 }, also: [] });
    expect((await x.claudeCalls())[1]?.stdin).toContain('"name": "P1"');
  });

  it("that Alfred says are one, whatever their words, are one", async () => {
    x = await problemsWorld([
      { answer: written() },
      { answer: written({ same_as: "P1", draft: null }) },
    ]);
    x.spots(7, SLOW);
    x.spots(8, { title: "Lists take ages to filter", body: "Four seconds." });
    await x.look();
    expect((await x.look()).drafts).toMatchObject([{ also: [{ number: 8 }] }]);
    expect((await x.claudeCalls())[1]?.stdin).toContain(SLOW.title);
  });

  it("that Alfred says a ticket covers get no draft, and say which until the user has seen it", async () => {
    x = await problemsWorld([{ answer: written({ same_as: "#10", draft: null }) }], {
      issues: [issue(7), issue(10, { title: "The footer" })],
    });
    x.spots(7, { title: "Bad year at the bottom", body: "It says 2024." });
    x.opens(10, "The footer");
    const known = await x.first();
    expect(known).toMatchObject({
      ...{ state: "known", from: { number: 7 }, version: null, body: null },
      said: "Bad year at the bottom\nIt says 2024.",
      note: 'Ticket #10, "The footer", covers this already, so there is no draft of it. If it doesn\'t, tell Alfred.',
    });
    // Its ticket being done or closed since says nothing of whether he was right.
    x.opens(10, "The footer", "closed");
    expect((await x.look()).drafts).toEqual([known]);
    const text = await x.callFile();
    expect(text).toContain(`## ${known.id}\nFrom the agent on #7: a ticket covers it already.`);
    expect(text).toContain("> It says 2024.");
    expect(x.problems.seen({ id: known.id }).drafts).toEqual([]);
    expect((await x.look()).drafts).toEqual([]);
    expect(await x.callFile()).toBe("");
  });

  it("that are a part left for the user's yes get a draft that says what can't be undone, whatever their own ticket covers", async () => {
    const reason = "Deletes data.\n**Door:** one-way: every row of the old table";
    x = await problemsWorld([
      { answer: written({ same_as: "#7", draft: null }) },
      { answer: written({}, { Risk: "high", "Risk reason": reason }) },
    ]);
    const title = "Needs your yes: drop the old users table";
    x.spots(7, { title, body: "Run `DROP TABLE users`.\n**Door:** one-way: every row" });
    const draft = await x.first();
    expect(draft).toMatchObject({ state: "ready", from: { number: 7 } });
    expect(draft.facts).toContain("Can't be undone: every row of the old table");
    expect((await x.claudeCalls())[0]?.stdin).not.toContain('"name": "#7"');
    expect(await x.count("issue create")).toBe(0); // it waits for the yes
  });

  it.each([
    "**Needs your yes:** drop it",
    "`needs your yes` - drop it",
    "_NEEDS  YOUR YES_: drop it",
  ])(
    "are never shown their own ticket as one that may cover them, however they say they need a yes: %s",
    async (title) => {
      x = await problemsWorld([{ answer: written() }]);
      x.spots(7, { title, body: "Run `DROP TABLE users`." });
      expect(await x.first()).toMatchObject({ state: "ready" });
      expect((await x.claudeCalls())[0]?.stdin).not.toContain('"name": "#7"');
    },
  );

  it("with an open ticket's title alone are Alfred's to judge", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.spots(7, SLOW);
    x.opens(9, SLOW.title);
    expect(await x.first()).toMatchObject({ state: "ready" });
    expect(await x.claudeCalls()).toHaveLength(1);
  });

  it("that the user dropped don't come back with the next run that lists them", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.spots(7, SLOW);
    const { id } = await x.first();
    expect(x.problems.drop({ id }).drafts).toEqual([]);
    x.spots(8, SLOW);
    expect((await x.look()).drafts).toEqual([]);
    expect(await x.claudeCalls()).toHaveLength(1);
    expect(await x.count("issue create")).toBe(0);
  });

  it("wait however long, and hold no ticket up", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.spots(7, SLOW);
    const draft = await x.first();
    x.clock.now = new Date(Date.now() + 400 * 24 * 60 * 60_000);
    expect(await x.first()).toEqual(draft);
    expect(state()).toBe("in_review");
  });
});

describe("Alfred's money for a draft", () => {
  it("is small, and counts toward the daily limit", async () => {
    x = await problemsWorld([{ answer: written(), usd: 0.4 }]);
    x.wrong();
    await x.look();
    const [call] = await x.claudeCalls();
    expect(call?.args[call.args.indexOf("--max-budget-usd") + 1]).toBe("1.00");
    const midnight = new Date(new Date().setHours(0, 0, 0, 0)).toISOString();
    // The run that reported it cost $1.
    expect(x.store((s) => s.spentSince(midnight))).toBeCloseTo(1.4);
  });

  it("isn't spent while the limit is reached: the agent's words show, and say why", async () => {
    x = await problemsWorld([{ answer: written() }]);
    x.wrong();
    x.spend(198.5);
    const draft = await x.first();
    expect(draft).toMatchObject({ state: "waiting", body: null, version: null, said: WHY });
    expect(draft.note).toMatch(/^These are the agent's own words\. Alfred writes it up tomorrow: /);
    expect(await x.claudeCalls()).toEqual([]);
    x.clock.now = new Date(Date.now() + 25 * 60 * 60_000);
    expect(await x.first()).toMatchObject({ state: "ready", note: null });
  });

  it("isn't spent again by itself after he failed: the agent's words show as its own", async () => {
    x = await problemsWorld([
      { answer: written({ draft: { title: "x", type: "docs", body: "no" } }) },
    ]);
    x.wrong();
    const draft = await x.first();
    expect(draft).toMatchObject({ state: "raw", body: null, said: WHY, version: null });
    expect(draft.note).toBe(
      "Alfred couldn't write this up: what he wrote didn't pass the checks. These are the agent's own words.",
    );
    expect(await x.claudeCalls()).toHaveLength(2); // once more after the checks
    x.clock.now = new Date(Date.now() + 60 * 60_000);
    await x.look();
    expect(await x.claudeCalls()).toHaveLength(2);
    await x.answer([{ answer: written() }]);
    x.problems.retry({ id: draft.id });
    expect(await x.first()).toMatchObject({ state: "ready" });
  });

  it("is kept when GitHub can't be reached, and he tries again later", async () => {
    x = await problemsWorld([{ answer: written() }], { refuse: "issue view" });
    x.wrong();
    expect(await x.first()).toMatchObject({ state: "waiting", said: WHY });
    expect((await x.first()).note).toContain("iStack tries again by itself.");
    expect(await x.claudeCalls()).toEqual([]);
    await x.setGithub({ refuse: "" });
    await x.look();
    expect(await x.claudeCalls()).toEqual([]);
    x.clock.now = new Date(Date.now() + 6 * 60_000);
    expect(await x.first()).toMatchObject({ state: "ready" });
  });

  it("isn't waited for past the draft's time", async () => {
    x = await problemsWorld([{ hang: true }], { deps: { limits: { ms: 300, usd: 1 } } });
    x.wrong();
    expect((await x.first()).note).toContain("Alfred couldn't write this up: he took too long.");
  });

  it("goes to the first ten of one run's list; the rest show in the agent's words", async () => {
    x = await problemsWorld([{ answer: written({ draft: null, what: "It is no problem." }) }]);
    x.spots(7, ...Array.from({ length: 12 }, (_, i) => ({ title: `Problem ${i}`, body: "" })));
    for (let i = 0; i < 12; i++) await x.look();
    expect(await x.claudeCalls()).toHaveLength(10);
    const { drafts } = await x.look();
    expect(drafts).toHaveLength(12);
    expect(drafts[0]?.note).toBe("Alfred wrote no draft of this: It is no problem.");
    expect(drafts[11]?.note).toContain("the first 10 problems of one run");
  });
});

it("a store saved before there were drafts opens, and what its runs listed becomes drafts", async () => {
  x = await problemsWorld([{ answer: written() }]);
  x.spots(7, SLOW);
  const old = new DatabaseSync(x.file("conductor.db"));
  old.exec("DROP TABLE problem_drafts");
  old.close();
  expect(await x.first()).toMatchObject({ state: "ready", from: { number: 7 }, changes: null });
});
