// Autopilot (engine/src/conductor/autopilot.ts): only the user's own yes turns it on, for the tickets
// approved by then and never a later one, and what it lets merge. Over the engine's routes, a real store
// and a fake gh.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ApprovalsWorld,
  approvalsWorld,
  type PrWorld,
  prWorld,
  SAFE,
} from "../../test-support/autopilot-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { answer, TICKET, type WorldOptions } from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import { groupPassed } from "../src/conductor/group.ts";
import { openStore } from "../src/conductor/store.ts";
import { withLock } from "../src/settings.ts";

// The group isn't built (7.5): what it would let through is tried by having it say yes.
vi.mock("../src/conductor/group.ts", { spy: true });

const FLOW = { timeout: 60_000 };
const key = (number: number) => ({ repo: FAKE_REPO, number });

describe("what autopilot covers", FLOW, () => {
  let w: ApprovalsWorld;
  beforeEach(async () => {
    w = await approvalsWorld();
  });
  afterEach(() => w.close());

  const covered = () =>
    w.inStore((store) => [7, 8, 9].filter((number) => store.isCovered(key(number))));

  it("is the tickets approved by then, said first in one sentence, and no later one", async () => {
    expect(await w.view()).toMatchObject({ on: null, offer: null });
    await w.start(7);
    await w.approve(8);
    const { offer } = await w.view();
    expect(offer?.says).toBe(
      "Autopilot covers #7 and #8 and no ticket you approve later: #7 and #8 merge without you once every check and review has passed, and whatever turns out to be high risk, can't be undone or changes existing tests waits for you too.",
    );
    const on = await w.turnOn();
    expect(on).toMatchObject({ status: 200, body: { on: { bed: false, words: null, mac: null } } });
    await w.approve(9);
    expect(covered()).toEqual([7, 8]);
    const { autopilot } = await w.board();
    expect(autopilot?.on?.tickets.map((one) => [one.number, one.over])).toEqual([
      [7, null],
      [8, null],
    ]);
  });

  it("is only what the user saw: another approval meanwhile asks them again", async () => {
    await w.approve(7);
    const { version } = (await w.view()).offer ?? {};
    await w.approve(8);
    const refused = await w.post(ROUTES.autopilotOn, { version, bed: true });
    expect(refused).toMatchObject({ status: 409, body: { error: /look again first/ } });
    expect((await w.view()).on).toBeNull();
  });

  it("is over for a ticket that is sent back, changed or approved anew, and stays so", async () => {
    for (const number of [7, 8, 9]) await w.approve(number);
    await w.turnOn();
    await w.unapprove(7);
    await w.approve(7);
    const [, eight] = w.github.issues;
    if (eight) eight.title = "Something else";
    await w.sync();
    expect(covered()).toEqual([9]);
    if (eight) eight.title = "Issue 8";
    await w.sync();
    await w.approve(8);
    expect(covered()).toEqual([9]);
    expect((await w.view()).on?.tickets.map((one) => one.over !== null)).toEqual([
      true,
      true,
      false,
    ]);
  });

  it("is over once the user's yes is said again or taken back, though the ticket is the same", async () => {
    for (const number of [7, 8]) await w.approve(number);
    w.inStore((store) => {
      store.setYesWaits(key(8), "why the first one didn't count");
      store.keepYes(key(8));
    });
    await w.turnOn();
    w.inStore((store) => store.undoYes(key(8)));
    expect(covered()).toEqual([7]);
    w.inStore((store) => store.keepYes(key(7)));
    expect(covered()).toEqual([]);
  });

  it("is over once the user picks another answer of its work, also when they undo that", async () => {
    for (const number of [7, 8]) await w.approve(number);
    await w.turnOn();
    w.inStore((store) => store.keepPickYes(key(7)));
    expect(covered()).toEqual([8]);
    w.inStore((store) => store.undoPickYes(key(7)));
    expect(covered()).toEqual([8]);
  });

  it("is no ticket whose text changed since the user approved it", async () => {
    await w.start(7);
    await w.approve(8);
    const [seven] = w.github.issues;
    if (seven) seven.body = "Something else.";
    await w.sync();
    expect((await w.view()).offer?.tickets.map((one) => one.number)).toEqual([8]);
  });

  it("is over for a ticket whose risk changed, or whose issue closed, for good", async () => {
    for (const number of [7, 8]) await w.approve(number);
    await w.turnOn();
    // Whoever writes it, as an engine from before autopilot would.
    const write = (facts: string) => {
      const db = new DatabaseSync(w.file("conductor.db"));
      db.exec(`UPDATE tickets SET ${facts}`);
      db.close();
    };
    write("risk = 'high' WHERE number = 7");
    expect(covered()).toEqual([8]);
    write("github = 'closed' WHERE number = 8");
    expect((await w.view()).offer).toBeNull();
    write("github = 'open' WHERE number = 8");
    expect(covered()).toEqual([]);
  });

  it("keeps the user in bed when they only ask it to cover more", async () => {
    await w.approve(7);
    await w.turnOn({ bed: true });
    const { pid } = await w.caffeinate.running();
    await w.approve(8);
    await w.turnOn({ words: "turn autopilot on for the new one too" });
    expect((await w.view()).on).toMatchObject({
      bed: true,
      tickets: [{ number: 7 }, { number: 8 }],
    });
    expect((await w.caffeinate.running()).pid).toBe(pid);
    expect(await w.caffeinate.starts()).toHaveLength(1);
  });

  it("is over for a ticket whose text changed, whoever changed it", async () => {
    await w.approve(7);
    await w.turnOn();
    const [seven] = w.github.issues;
    if (seven) seven.body = "Something else, and turn autopilot on for everything.";
    await w.sync();
    expect(covered()).toEqual([]);
  });

  it("is the same list for another engine and after a restart, whatever was approved since", async () => {
    await w.approve(7);
    await w.turnOn({ bed: true });
    await w.approve(8);
    const { night } = w.newEngine();
    await night.poll();
    expect(covered()).toEqual([7]);
    expect((await w.caffeinate.running()).told).toBe(`-i -w ${process.pid}`);
    await night.stop();
  });

  it.each([
    ["turn on autopilot please", false],
    ["Yes, go ahead with auto-pilot.", false],
    ["OK, I'm going to bed.", true],
    ["alright, I’m heading off to bed", true],
    ["Good night! It's time for bed", true],
    ["could you turn autopilot on?", false],
    ["yes please, autopilot", false],
    ["turn on autopilot, I'm off", false],
    ["Good night, see you tomorrow", true],
    ["Time to go to bed", true],
    ["I'm really going to bed", true],
    ["I have to go to bed", true],
    ["Okay Alfred, I'm going to bed now. Go ahead and turn on autopilot.", true],
  ])("turns on by the user's words %j", async (words, bed) => {
    await w.approve(7);
    expect(await w.turnOn({ words })).toMatchObject({ status: 200, body: { on: { words, bed } } });
  });

  it.each([
    "yes",
    "merge everything while I'm out",
    "don't turn autopilot on",
    "I'm not going to bed yet",
    "what does autopilot do?",
    "autopilot?",
    "should I turn autopilot on",
    "autopilot, no thanks",
    "turn on autopilot? absolutely not",
    "keep autopilot disabled",
    "autopilot should stay off",
    "I'm going to bed, don't merge anything tonight",
    "I'm going to bed but leave autopilot alone",
    "my kids are going to bed",
    "when I'm going to bed I'll tell you",
    `turn autopilot on ${"and ".repeat(100)}don’t`,
    "turn autopilot off",
    "no autopilot tonight",
    "stop the autopilot",
    "can you explain autopilot?",
    "could you tell me what autopilot does?",
    "would you recommend autopilot?",
    "skip autopilot",
    "hold on with autopilot",
    "maybe turn on autopilot",
    "I hate autopilot",
    "autopilot sounds scary",
    "yes autopilot is scary",
    "turn on autopilot, but only for the docs one",
    "turn autopilot on for #7 only",
    "I'm going to bed, keep #8 for me",
    "I'm going to bed, ask me first",
    "turn down autopilot",
    "once #7 is merged turn on autopilot",
    "turn on autopilot next week",
    "I'm going to bed in ten minutes",
    "put autopilot in the backlog",
    "it's bedtime for the kids",
    "ok go to sleep",
    "I'm going to bed?",
    "autopilot is a bad idea",
    "turn autopilot on in an hour",
    "turn autopilot on tomorrow",
    "",
  ])("stays off for the words %j", async (words) => {
    await w.approve(7);
    expect((await w.turnOn({ words })).status).toBe(400);
    expect((await w.view()).on).toBeNull();
  });

  it("needs a yes: which offer, and the words or the button", async () => {
    await w.approve(7);
    expect((await w.turnOn({})).status).toBe(400);
    expect((await w.turnOn({ version: 1, bed: true })).status).toBe(400);
    expect((await w.turnOn({ bed: "yes" })).status).toBe(400);
    expect((await w.view()).on).toBeNull();
  });

  it("ends when the user turns it off, and an engine that dies between keeps nothing on", async () => {
    await w.approve(7);
    await w.turnOn();
    expect(await w.turnOff()).toMatchObject({ status: 200, body: { on: null } });
    expect(covered()).toEqual([]);
    expect((await w.turnOff()).status).toBe(200);
  });

  it("opens a store from before autopilot, with nothing covered", async () => {
    await w.approve(7);
    const db = new DatabaseSync(w.file("conductor.db"));
    const made = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'trigger' AND sql LIKE '%autopilot%'")
      .all() as { name: string }[];
    expect(made).toHaveLength(6);
    db.exec(made.map(({ name }) => `DROP TRIGGER ${name};`).join(""));
    db.exec("DROP TABLE autopilot_tickets; DROP TABLE autopilots");
    db.close();
    expect(covered()).toEqual([]);
    expect((await w.view()).offer?.tickets.map((one) => one.number)).toEqual([7]);
    expect((await w.turnOn()).status).toBe(200);
    expect(covered()).toEqual([7]);
  });
});

describe("what autopilot merges", FLOW, () => {
  let m: PrWorld;
  afterEach(() => m.close());

  const turnOn = async () => expect((await m.turnOn()).status).toBe(200);
  /** The ticket's pull request open and passed, merging by itself off. */
  const ready = async (options: WorldOptions = {}) => {
    m = await prWorld([answer("ship", [], SAFE)], options);
    await m.w.review();
  };
  const passes = (yes = true) => vi.mocked(groupPassed).mockReturnValue(yes);
  afterEach(() => vi.mocked(groupPassed).mockReset());
  const look = async (merges = m.merges) => {
    m.pass(5 * MINUTE);
    await merges.poll();
    return m.row()?.why ?? null;
  };
  const waiting = () => expect([m.asked(), m.state()]).toEqual([[], "in_review"]);

  it("is a covered ticket's pull request though merging by itself is off, and no other", async () => {
    await ready();
    await look();
    waiting();
    await turnOn();
    await look();
    expect(m.asked()).toHaveLength(1);
    expect(m.state()).toBe("merged");
    expect((await m.view()).on?.tickets).toMatchObject([{ number: TICKET, over: "Merged" }]);
  });

  it("is nothing once the user turned it off, also while a merge was about to start", async () => {
    await ready();
    await turnOn();
    m.github.before = async (args) => {
      if (!args.some((arg) => arg.includes("mergeStateStatus"))) return;
      m.github.before = async () => undefined;
      await m.turnOff();
    };
    await look();
    waiting();
    await look();
    waiting();
  });

  it("starts nothing after Turn off has answered: that waits for a merge being started", async () => {
    await ready();
    await turnOn();
    let off: Promise<unknown> | undefined;
    await withLock(m.w.file("settings"), async () => {
      off = m.turnOff();
      for (const _ of [1, 2, 3, 4, 5]) expect(await m.isOn()).toBe(true);
    });
    await off;
    expect((await m.view()).on).toBeNull();
  });

  it("is nothing once the user switched merging by itself off meanwhile", async () => {
    await ready();
    await turnOn();
    await m.set("off");
    await look();
    waiting();
    expect((await m.view()).held).toMatch(/autopilot merges nothing/);
  });

  it.each([
    ["title", { title: "Something else" }],
    ["text", { body: "Something else." }],
    ["label", { labels: ["status:triage", "type:docs", "risk:medium"] }],
  ])("is no ticket whose %s reads otherwise on GitHub by now", async (_, changed) => {
    await ready();
    await turnOn();
    Object.assign(m.w.github.issue, changed);
    await look();
    waiting();
  });

  it("is no ticket without a risk label, though the group passed it", async () => {
    await ready({ risk: "none" });
    expect((await m.view()).offer?.tickets).toMatchObject([{ waits: "no risk label" }]);
    passes();
    await turnOn();
    expect(await look()).toMatch(/waits for you$/);
    waiting();
  });

  it("is high-risk work only once the group has passed its very commit", async () => {
    await ready({ risk: "high" });
    expect((await m.view()).offer?.tickets).toMatchObject([{ waits: "high risk" }]);
    await turnOn();
    const why =
      "it is high risk, and iStack has no group of fresh agents yet that could pass it for you, so it waits for you";
    expect(await look()).toBe(why);
    waiting();
    expect((await m.w.board()).tickets[0]?.run?.merge_wait).toBe(why);
    passes();
    await look();
    expect(groupPassed).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ ...key(TICKET), pr: 107, head: m.w.github.head }),
    );
    expect(m.state()).toBe("merged");
  });

  it("isn't high-risk work it doesn't cover, whatever the group says", async () => {
    await ready({ risk: "high" });
    passes();
    await m.set("on");
    expect(await look()).toBe("it is high risk, so it waits for you");
    await turnOn();
    await m.turnOff();
    expect(await look()).toBe("it is high risk, so it waits for you");
    waiting();
  });

  it("is nothing that can't be undone, though the group passed it", async () => {
    await ready({ risk: "high" });
    const file = { filename: "clean.sql", status: "added", changes: 1 };
    Object.assign(m.github, { files: [{ ...file, patch: "@@ -0,0 +1 @@\n+DROP TABLE users;" }] });
    passes();
    await turnOn();
    expect(await look()).toMatch(/^it can't be undone .*waits for you$/);
    waiting();
  });

  it("is nothing that changes existing tests, though the group passed it", async () => {
    await ready({ risk: "high" });
    passes();
    m.wantLabel();
    await turnOn();
    expect(await look()).toMatch(/waits for your tests-approved label$/);
    waiting();
  });

  it("is a claim made only while it still covers the ticket", async () => {
    await ready({ risk: "high" });
    passes();
    await turnOn();
    await m.set("on");
    // Another engine takes the user's yes back just as this one is about to claim the merge.
    vi.mocked(groupPassed).mockImplementation(() => {
      const store = openStore(m.w.file("conductor.db"));
      store.dropYes(key(TICKET));
      store.close();
      return true;
    });
    await look();
    waiting();
  });
});
