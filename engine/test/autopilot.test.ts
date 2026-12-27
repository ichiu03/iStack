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
import { answer, rate, TICKET, type WorldOptions } from "../../test-support/review-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { ROUTES, type Ticket } from "../src/api.ts";
import { autopilotMerges, offerNow } from "../src/conductor/autopilot.ts";
import { riskWaits } from "../src/conductor/group.ts";
import { isOurs } from "../src/conductor/pr-waits.ts";
import { withLock } from "../src/settings.ts";

// Spied on only to act between a look at a pull request and the claim of its merge.
vi.mock("../src/conductor/group.ts", { spy: true });
vi.mock("../src/conductor/autopilot.ts", { spy: true });
vi.mock("../src/conductor/pr-waits.ts", { spy: true });
vi.mock("../src/settings.ts", { spy: true });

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
      "Autopilot covers #7 and #8 and no ticket you approve later: #7 and #8 merge without you once every check and review has passed, whatever turns out to be high risk needs a whole group of fresh agents to pass it, and whatever can't be undone or changes existing tests waits for you.",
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
    w.inStore((store) => store.undoYes(key(7)));
    expect(covered()).toEqual([8]);
  });

  it("isn't offered for a ticket whose work waits for its old title, whatever the user picked since", async () => {
    for (const number of [7, 8]) await w.approve(number);
    const offered = () => w.inStore((s) => offerNow(s, FAKE_REPO)?.tickets.map((t) => t.number));
    const {
      state: _,
      created_at: __,
      updated_at: ___,
      ...was
    } = w.inStore((store) => store.ticket(FAKE_REPO, 7) as Ticket);
    w.inStore((store) => {
      store.upsert({ ...was, title: "Something else" }, w.clock.now);
      store.keepPickYes(key(7));
    });
    expect(offered()).toEqual([8]);
    w.inStore((store) => {
      store.upsert(was, w.clock.now);
      store.undoYes(key(7));
    });
    expect(offered()).toEqual([7, 8]);
  });

  it("is over once the ticket's merge was undone", async () => {
    await w.start(7);
    await w.turnOn();
    await w.end(7);
    w.inStore((store) => {
      store.watchMerge({ ...key(7), pr: 107 }, w.clock.now); // so that its yes is kept
      store.setState(FAKE_REPO, 7, "merged", w.clock.now);
    });
    expect(covered()).toEqual([7]);
    w.inStore((store) => store.setState(FAKE_REPO, 7, "approved", w.clock.now));
    expect(covered()).toEqual([]);
    expect(w.inStore((store) => store.yes(FAKE_REPO, 7))).toBeDefined();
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
    ["would you please start autopilot?", false],
    ["yes please, autopilot", false],
    ["turn on autopilot, I'm off", false],
    ["I'm going to bed, good night", true],
    ["Good night. Turn on autopilot.", false],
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
    "would you use autopilot?",
    "Okay, thanks Alfred. Good night.",
    "Good night, see you tomorrow",
    '"use autopilot"',
    "\u201cturn on autopilot\u201d",
    "I'm off, \u201cI'm going to bed\u201d",
    "'use autopilot'",
    "will you use autopilot tonight?",
    "can you go on autopilot",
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
    expect(made).toHaveLength(7);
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
  const ready = async (options: WorldOptions = {}, times = 1) => {
    const all = times * (options.risk === "high" ? 3 : 1); // the group's three, each asked
    m = await prWorld(Array(all).fill(answer("ship", [], SAFE)), options);
    await m.w.review();
  };
  afterEach(() => {
    for (const spied of [riskWaits, autopilotMerges, isOurs, withLock])
      vi.mocked(spied).mockReset();
  });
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

  it.each([
    ["harmless", "page-1.md"],
    ["risky", "engine/src/settings.ts"],
  ])(
    "is no ticket without a risk label, also when what it changes is %s",
    async (_what, filename) => {
      m = await prWorld(Array(3).fill(answer("ship", [], SAFE)), { risk: "none" });
      Object.assign(m.w.runner.deps, { gh: m.gh });
      m.github.files = [{ filename, status: "modified" }];
      await m.w.review();
      expect((await m.view()).offer?.tickets).toMatchObject([{ waits: "no risk label" }]);
      await turnOn();
      expect(await look()).toMatch(/waits for you$/);
      waiting();
    },
  );

  it("is high-risk work that the whole group has passed", async () => {
    await ready({ risk: "high" });
    const { offer } = await m.view();
    expect(offer?.tickets).toMatchObject([{ waits: null, group: true }]);
    expect(offer?.says).toContain(
      "#7 (high risk) merges without you once a whole group of fresh agents has passed it too, ",
    );
    await look();
    waiting(); // nothing without autopilot
    await turnOn();
    await look();
    expect([m.asked().length, m.state()]).toEqual([1, "merged"]);
  });

  it("isn't high-risk work that one fresh agent passed, and says so, until the group it then asks has", async () => {
    await ready({}, 4);
    await rate(m.w, "high");
    await turnOn();
    const why =
      "it is high risk, and no whole group of fresh agents has passed it as it is now, so it waits for you";
    expect(await look()).toBe(why);
    waiting();
    expect((await m.w.board()).tickets[0]?.run?.merge_wait).toBe(why);
    await m.night.poll();
    expect(await m.isOn()).toBe(true); // the group is asked by itself
    await m.w.review();
    await look();
    expect([m.state(), m.seen.length]).toEqual(["merged", 4]);
  });

  it("is said right in the offer, for what iStack knows of the pull request by then", async () => {
    await ready();
    const waits = async () => (await m.view()).offer?.tickets[0]?.waits;
    expect(await waits()).toBeNull();
    m.wantLabel();
    await m.set("on");
    await look();
    expect(await waits()).toBe("changes existing tests");
    m.w.inStore((store) => store.dropMerge(FAKE_REPO, m.row()?.pr ?? 0));
    expect(await waits()).toBeNull();
    m.w.inStore((store) => store.raiseRisk(m.w.key, "it changes the sign-in"));
    const [ticket] = (await m.view()).offer?.tickets ?? [];
    expect(ticket).toMatchObject({ waits: null, group: true }); // the group is asked by itself
  });

  it("asks for the group's pass again as it claims the merge", async () => {
    await ready();
    await turnOn();
    vi.mocked(riskWaits).mockReturnValue({ waits: null, autopilot: true }); // as if it had passed till now
    await look();
    waiting();
  });

  it("isn't high-risk work it doesn't cover, though the group passed it", async () => {
    await ready({ risk: "high" });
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
    await turnOn();
    expect(await look()).toMatch(/^it can't be undone .*waits for you$/);
    waiting();
  });

  it("is nothing that changes existing tests, though the group passed it", async () => {
    await ready({ risk: "high" });
    m.wantLabel();
    await turnOn();
    expect(await look()).toMatch(/waits for your tests-approved label$/);
    waiting();
  });

  it("is a claim of low risk only while it still covers the ticket", async () => {
    await ready();
    await turnOn();
    let asked = 0;
    vi.mocked(autopilotMerges).mockImplementation((store) => {
      asked += 1; // whether to look at it, then whether to merge it: the claim is right after that
      if (asked === 2) store.dropYes(key(TICKET));
      return true;
    });
    await look(m.newMerges());
    expect([asked, m.w.inStore((store) => store.isCovered(key(TICKET)))]).toEqual([2, false]);
    waiting();
  });

  it("is nothing the look before it was for the setting, and GitHub has the ticket otherwise", async () => {
    await ready();
    await m.set("on");
    m.w.github.issue.labels = [...DOCS_TICKET.filter((one) => one !== "size:S"), "size:M"];
    // As it is about to merge by the setting, the user turns that off and autopilot on.
    vi.mocked(withLock).mockImplementationOnce(async (...args) => {
      await m.set("off");
      await turnOn();
      return withLock(...args);
    });
    await look(m.newMerges());
    expect(await m.isOn()).toBe(true);
    waiting();
  });

  it.each<[string, () => object, string]>([
    ["changed", () => ({ body: "No, not this" }), "changed on GitHub"],
    ["closed", () => ({ state: "CLOSED" }), "its ticket was closed on GitHub"],
  ])("is nothing whose ticket the user %s while it was looked at", async (_, edit, why) => {
    await ready();
    await turnOn();
    let done = false;
    // By the time the last look at the pull request begins, after all the rest was read.
    m.github.before = async (args) => {
      if (done || !args.some((one) => one.includes("mergeStateStatus"))) return;
      done = true;
      Object.assign(m.w.github.issue, edit());
    };
    expect(await look()).toContain(why);
    expect(done).toBe(true);
    waiting();
  });

  it.each(["low", "high"])(
    "is nothing of %s risk that ends in a commit someone else pushed",
    async (risk) => {
      await ready({ risk }, 3);
      await turnOn();
      await m.w.push({ "mine.md": "By hand.\n" });
      await m.w.review();
      expect(await look()).toBe("you pushed to it, so merging waits for your yes");
      waiting();
      const { ready: next, waiting: waits } = await m.catchUp();
      expect([next.length, waits[0]?.not_merged]).toEqual([
        0,
        "Not merged: you pushed to it, so merging waits for your yes.",
      ]);
      expect(waits[0]?.recommended?.pick).toBe(
        risk === "low" ? "Merge it." : "Try it, then merge it.",
      );
      if (risk === "high") {
        await m.set("on"); // which is no yes to that: only autopilot lets high risk in
        const head = await m.w.push({ "more.md": "By hand too.\n" });
        await m.w.review();
        await look();
        const why = "you pushed to it, so merging waits for your yes";
        expect(m.row()).toMatchObject({ head, why, held: true });
        waiting();
      }
      await m.night.poll();
      expect(await m.isOn()).toBe(false);
      if (risk !== "low") return;
      await m.set("on"); // which is the user's yes to that
      await look();
      expect(m.state()).toBe("merged");
    },
  );

  it("is a pull request whose branch GitHub brought up to date because iStack asked", async () => {
    await ready({}, 2);
    await turnOn();
    const before = m.w.github.head;
    m.w.inStore((store) => store.setUpdated(m.w.key, before));
    const head = await m.w.push({ "main.md": "Main moved on.\n" });
    m.github.answer = async (args) =>
      args.at(-1)?.endsWith(`/commits/${head}`)
        ? {
            parents: [{ sha: before }, { sha: m.w.github.git("rev-parse", "main") }],
            committer: { login: "web-flow" },
          }
        : undefined;
    await m.w.review();
    await look();
    expect(m.state()).toBe("merged");
  });

  it("asks again as it claims the merge whether the commit is iStack's own", async () => {
    await ready({ risk: "high" });
    await turnOn();
    const db = new DatabaseSync(m.w.file("conductor.db"));
    vi.mocked(riskWaits).mockImplementation(() => {
      db.exec("DELETE FROM own_commits");
      return { waits: null, autopilot: true };
    });
    vi.mocked(isOurs).mockResolvedValue(true);
    await look(m.newMerges());
    db.close();
    waiting();
  });

  it("keeps with the merge that the user never okayed it, for the report and the ticket's page", async () => {
    await ready();
    await turnOn();
    await look();
    const words = "Merged on autopilot: you didn't okay this merge.";
    const report = await m.catchUp();
    expect(report.merged).toMatchObject([{ number: TICKET, unasked: words }]);
    expect(report.summary).toContain("1 merged by iStack on autopilot;");
    const shown = async () => (await m.w.board()).tickets[0] ?? {};
    // Why it was merged is said with it, as of any merge of iStack's.
    const why_merged = expect.stringMatching(/^iStack merged it by itself\. It was low risk/);
    expect(report.merged).toMatchObject([{ why_merged }]);
    expect(await shown()).toMatchObject({ why_merged, unasked: words });
    m.w.inStore((store) => {
      for (const row of store.mainWatches(FAKE_REPO)) store.putWatch({ ...row, state: "broke" });
    });
    // It broke main, so nothing calls it merged.
    expect(Object.keys(await shown())).not.toContain("why_merged");
    expect(Object.keys(await shown())).not.toContain("unasked");
  });

  it("says from the start that nobody okayed the plan, as it waits, is ready and is merged", async () => {
    await ready();
    const db = new DatabaseSync(m.w.file("conductor.db"), { enableForeignKeyConstraints: false });
    const { number } = key(TICKET); // a plan from before the run that opened its pull request
    db.prepare(
      "INSERT INTO plans (repo, number, attempt, title, labels, words) VALUES (?, ?, 0, 't', '[]', '{}')",
    ).run(FAKE_REPO, number);
    db.close();
    const unasked = "Built on autopilot: you didn't okay its plan.";
    const now = await m.catchUp();
    expect([now.waiting, now.ready]).toMatchObject([[{ number, for: "check", unasked }], []]);
    expect((await m.w.board()).tickets[0]?.unasked).toBe(unasked);
    await turnOn();
    const later = await m.catchUp();
    expect([later.waiting, later.ready]).toMatchObject([[], [{ number, unasked }]]);
    await look();
    const words = "Merged on autopilot: you okayed neither its plan nor this merge.";
    expect((await m.catchUp()).merged).toMatchObject([{ number, unasked: words }]);
    m.w.inStore((store) => store.okayPlan({ ...key(TICKET), attempt: 0 }));
    expect((await m.w.board()).tickets[0]?.unasked).toBe(words); // as it was when it merged
  });

  it("says nothing of that for a merge the user's own setting let in", async () => {
    await ready();
    await m.set("on");
    await look();
    const report = await m.catchUp();
    expect(report.merged).toMatchObject([{ number: TICKET }]);
    expect(report.merged[0]).not.toHaveProperty("unasked");
    expect(report.summary).toContain("1 merged by iStack;");
  });

  it("is said to go on when it is turned off after GitHub was asked", async () => {
    await ready();
    await turnOn();
    m.github.merge = async () => {}; // it took that, and hasn't done it yet
    await look();
    const { body } = await m.turnOff();
    expect(body).toMatchObject({
      still: "GitHub was already asked to merge #7, so that may still go in.",
    });
    expect((await m.view()).still).toBeUndefined();
  });

  it("is a claim of high risk only while it still covers the ticket", async () => {
    await ready({ risk: "high" });
    await turnOn();
    await m.set("on");
    // Another engine takes the user's yes back just as this one is about to claim the merge.
    let looked = false;
    vi.mocked(riskWaits).mockImplementation(() => {
      looked = true;
      return { waits: null, autopilot: true };
    });
    const { deps } = m.w.runner;
    const now = () => {
      if (looked) m.w.inStore((store) => store.dropYes(key(TICKET)));
      return m.now();
    };
    Object.assign(deps, { now });
    await look(m.newMerges());
    expect(looked).toBe(true);
    waiting();
  });
});
