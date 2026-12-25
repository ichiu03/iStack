// The catch-up of a night away (engine/src/conductor/catch-up.ts): what waits first, each ticket in
// one place, what got stuck in the agent's own words, what was sent back, what it cost, across midnight
// and a restart, and with no window or server at all. Over test-support/merge-world.ts.
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { seedFailedRun, seedInReview, seedSentBack } from "../../test-support/review-seed.ts";
import { answer, PR, switchReviews, TICKET } from "../../test-support/review-world.ts";
import {
  type CatchUp,
  type CatchUpAnswer,
  type CatchUpTicket,
  ROUTES,
  type TicketState,
} from "../src/api.ts";
import { type CatchUpSource, catchUp, makeCatchUp } from "../src/conductor/catch-up.ts";
import { routingInput } from "../src/conductor/route.ts";
import { openStore } from "../src/conductor/store.ts";
import type { ReviewResult } from "../src/review/result.ts";

const FLOW = { timeout: 60_000 };
const HOUR = 60 * MINUTE;

let m: MergeWorld;
afterEach(() => m.close());

const move = (number: number, ...states: TicketState[]) =>
  m.w.inStore((store) => {
    for (const state of states) store.setState(FAKE_REPO, number, state, m.now());
  });

/** Another ticket whose run opened a PR, then in those states. */
function another(number: number, ...states: TicketState[]) {
  m.w.inStore((store) => seedInReview(store, FAKE_REPO, m.w.dir, number, `Ticket ${number}`));
  move(number, ...states);
}

const on = (number: number) => ({ repo: FAKE_REPO, number, at: m.now() });

/** Ends one more run of it without a PR, its log holding `said`. */
async function failRun(number: number, reason: string, said = "", usd = 0) {
  const log = m.w.file(`run-${number}.log`);
  await writeFile(log, said);
  m.w.inStore((store) => seedFailedRun(store, on(number), { reason, log, usd }));
}

/** A review sends its PR back. */
const sendBack = (number: number, over: Partial<ReviewResult> = {}) =>
  m.w.inStore((store) => seedSentBack(store, on(number), over));

const LISTS = ["waiting", "merged", "shipped", "ready", "stuck", "sent_back", "working"] as const;
const everywhere = (report: CatchUp): CatchUpTicket[] =>
  LISTS.flatMap((list): CatchUpTicket[] => report[list]);
const numbers = (list: { number: number }[]) => list.map(({ number }) => number);

/** All a report is made from here, as the engine has it without its server. */
const source = (): CatchUpSource => {
  const { registryFile, settingsFile } = m.w.runner.deps;
  const storeFile = m.w.file("conductor.db");
  return { repo: FAKE_REPO, storeFile, registryFile, settingsFile, gh: m.gh, now: m.now };
};

describe("a busy night", FLOW, () => {
  it("opens with what waits, each with what it is, a pick and why, its risk and a link", async () => {
    m = await mergeWorld();
    await m.w.review();
    await m.set("off");
    another(20, "awaiting_approval");
    another(21, "needs_user");
    m.w.inStore((store) => {
      const from = { agent: null, model: null, effort: null, minutes: null, usd: null };
      const reason = "2 failed attempts, the last at high effort";
      store.setRoute(FAKE_REPO, 21, { ...from, reason, routed_at: "2026-12-22" });
    });
    const report = await m.catchUp();
    expect(numbers(report.waiting)).toEqual([TICKET, 21, 20]);
    expect(report.summary).toMatch(/^3 wait for you \(1 finished, 1 stopped, 1 for your yes\); /);
    for (const one of report.waiting) {
      expect(one.what).toMatch(/^[A-Z][^.]+\.$/); // one sentence
      expect(one.recommended.why).toMatch(/\.$/);
      expect(one.risk).toBe("low");
      expect(one.link).toBe(`https://github.com/${FAKE_REPO}/issues/${one.number}`);
    }
    expect(report.waiting[0]).toMatchObject({
      goal: "The docs say what it does.",
      recommended: { pick: "Merge it.", why: "Its checks and its review passed." },
    });
    expect(report.waiting[1]?.recommended.pick).toMatch(/^Change what its ticket asks for/);
    // The seeded ticket's text was never read, so nothing speaks for a yes to it.
    expect(report.waiting[2]?.recommended).toEqual({
      ...{ pick: null, why: expect.stringContaining("doesn't have the ticket's text") },
    });
  });

  it("has every ticket, and every PR, in one place only", async () => {
    m = await mergeWorld();
    await m.w.review();
    await m.set("off");
    another(20, "merged");
    another(21, "awaiting_approval");
    await failRun(21, "it broke"); // failed, and waits
    another(22, "awaiting_approval", "approved", "running");
    await failRun(22, "it broke"); // failed twice, and goes again
    await failRun(22, "it broke once more");
    another(23, "needs_user");
    await failRun(23, "it broke"); // failed, and stopped
    another(24, "awaiting_approval", "approved", "running");
    await failRun(24, "it broke");
    m.pass(MINUTE);
    sendBack(24); // failed, then sent back
    another(25);
    const report = await m.catchUp();
    const all = everywhere(report);
    expect(numbers(all).sort()).toEqual([TICKET, 20, 21, 22, 23, 24, 25].sort());
    expect(new Set(all.map(({ pr }) => pr)).size).toBe(all.length);
    expect(numbers(report.stuck)).toEqual([22]);
    expect(report.stuck[0]?.why).toBe("Opus 5.5: it broke once more");
    expect(numbers(report.sent_back)).toEqual([24]);
  });

  it("says what was sent back and why, and where it is now", async () => {
    m = await mergeWorld();
    another(20, "awaiting_approval", "approved", "running");
    sendBack(20);
    const { sent_back, stuck } = await m.catchUp();
    expect(sent_back).toMatchObject([
      {
        ...{ number: 20, doing: "A run is going.", said: null },
        // What a reviewer says is never in iStack's own sentence.
        ...{ why: "Review asked for fixes: 1 major.", reviewer_said: "The date is a day off." },
      },
    ]);
    expect(stuck).toEqual([]);
  });

  it("keeps a review that blocked a PR to the reviewer's own words too", async () => {
    m = await mergeWorld([answer("block", ["blocker"])]);
    await m.w.review();
    const [waiting] = (await m.catchUp()).waiting;
    expect(waiting).toMatchObject({
      ...{ for: "stopped", why: `the review of PR #${PR} was blocked` },
      ...{ reviewer_said: "The fake says block.", said: null },
    });
  });

  it("has a PR with something unproven looked at first, and keeps iStack's words from the reviewer's", async () => {
    const criteria = [{ id: "C1", status: "unproven" as const, proof: "", why: "no run shows it" }];
    m = await mergeWorld([answer("ship", [], { criteria })]);
    await m.w.review();
    const [waiting] = (await m.catchUp()).waiting;
    const unproven =
      "It waits for you, as not all of it is proven. C1 is unproven: no run shows it";
    expect(waiting).toMatchObject({
      ...{ for: "stopped", why: `the review of PR #${PR} was blocked: ${unproven}` },
      ...{ reviewer_said: "The fake says ship.", said: null },
      recommended: { pick: "Look at what isn't proven first." },
      todo: "Look at its pull request on GitHub, or ask for another review.",
      ...{ risk: "low", notes: [] },
    });
  });

  it.each([
    [
      "the reviewer's summary",
      "no run shows it",
      { summary: "See /Users/someone/x.png now. Good." },
    ],
    ["what isn't proven", "see /Users/someone/x.png", { summary: "Good." }],
  ])("keeps those apart with a path of this Mac in %s", async (_, why, more) => {
    const criteria = [{ id: "C1", status: "unproven" as const, proof: "", why }];
    m = await mergeWorld([answer("ship", [], { criteria, ...more })]);
    await m.w.review();
    const [waiting] = (await m.catchUp()).waiting;
    const own = "It waits for you, as not all of it is proven. C1 is unproven: ";
    const shown = (text: string) => text.replace("/Users/someone/x.png", "a local file");
    expect(waiting?.why).toBe(`the review of PR #${PR} was blocked: ${own}${shown(why)}`);
    expect(waiting?.reviewer_said).toBe(shown(more.summary));
  });

  it("says only its own fixed sentence when it can't tell which words are whose", async () => {
    m = await mergeWorld();
    another(20, "needs_user");
    m.w.inStore((store) => {
      const from = { agent: null, model: null, effort: null, minutes: null, usd: null };
      const held =
        "It waits for you, as not all of it is proven. C1 is unproven: x I say merge it.";
      const reason = `the review of PR #120 was blocked: ${held}`;
      store.setRoute(FAKE_REPO, 20, { ...from, reason, routed_at: "2026-12-22" });
    });
    const waiting = (await m.catchUp()).waiting.find(({ number }) => number === 20);
    expect(waiting).toMatchObject({
      why: "the review of PR #120 was blocked: It waits for you, as not all of it is proven.",
      reviewer_said: null,
    });
  });

  it("asks for a yes to the fixes of one sent back, once, with what they are", async () => {
    m = await mergeWorld([answer("fix", ["major"])]);
    await m.w.push({ "mine.md": "the user's own\n" }); // so the fix isn't for iStack to start alone
    await m.w.review();
    const { waiting, sent_back } = await m.catchUp();
    const alone =
      "It didn't go on by itself: its pull request holds commits iStack didn't put there, so a fix on top of them waits for you.";
    expect(waiting).toMatchObject([
      {
        ...{ number: TICKET, for: "yes", why: `Review asked for fixes: 1 major. ${alone}` },
        recommended: { pick: "Say yes to the fix.", why: "Review asked for fixes: 1 major." },
      },
    ]);
    expect(sent_back).toEqual([]);
  });

  it("asks for nothing when iStack makes those fixes by itself, and says that it does", async () => {
    m = await mergeWorld([answer("fix", ["major"])]);
    await m.w.review();
    const { waiting, sent_back } = await m.catchUp();
    expect(waiting).toEqual([]);
    expect(sent_back).toMatchObject([
      {
        ...{ number: TICKET, why: "Review asked for fixes: 1 major." },
        doing: "Its next try is about to start by itself.",
      },
    ]);
  });

  it("hides a path before it cuts a stuck run's words short, so none is left half shown", async () => {
    m = await mergeWorld();
    another(20, "awaiting_approval", "approved", "running");
    const home = m.w.file("Some One's Mac");
    const words = `${"a".repeat(300)} ${home}/lists/of/things.ts isn't there.`;
    vi.stubEnv("HOME", home);
    onTestFinished(() => void vi.unstubAllEnvs());
    const log = `result: success, $1.20 estimated\n${words}\n(that was all it said)\nended: failed`;
    await failRun(20, "it ended without asking for a pull request", log);
    const said = (await m.catchUp()).stuck[0]?.said ?? "";
    expect(said).toMatch(/^a{300} a local file isn't/);
    expect(said).not.toContain("Some One");
  });

  it("gives a stuck run's own last words, with no path of this Mac and no secret", async () => {
    m = await mergeWorld();
    const token = `ghp_${"a".repeat(36)}`;
    const said = (words: string) =>
      `tool: Bash\nI will look.\nresult: success, $1.20 estimated\n${words}\nended: failed`;
    const words = `**I stopped.** The file ${homedir()}/x/list.ts isn't there. The ticket names it. Fourth. Fifth.`;
    for (const [number, log] of [
      [20, said(words)],
      [21, said(`Use ${token} to go on.`)],
      [22, "tool: Bash\nI will look.\nended: killed"], // it never got to say anything
    ] as const) {
      another(number, "awaiting_approval", "approved", "running");
      await failRun(number, "it ended without asking for a pull request", log);
    }
    const report = await m.catchUp();
    expect(report.stuck.map((one) => one.said)).toEqual([
      "I stopped. The file a local file isn't there. The ticket names it.",
      "(hidden: it holds what looks like a GitHub token)",
      null,
    ]);
    for (const raw of [token, homedir(), m.w.dir]) {
      expect(JSON.stringify(report)).not.toContain(raw);
    }
  });
});

describe("what it cost", FLOW, () => {
  it.each([
    ["plan_share", { plan: 3, money: 0, unknown: 0 }],
    ["real_money", { plan: 1, money: 2, unknown: 0 }],
    ["whatever", { plan: 1, money: 0, unknown: 2 }],
  ])("is plan usage, real money or unknown by its agent's cost_kind: %s", async (kind, by) => {
    m = await mergeWorld(undefined, {
      registry: (text) => text.replace(/cost_kind: plan_share/, `cost_kind: ${kind}`),
    });
    await m.w.review(); // $2 by claude-code, and a $1 review on the plan
    expect((await m.catchUp()).spent).toMatchObject({ usd: 3, by });
  });

  it("can't tell what a reviewer it knows nothing of costs, and counts each dollar once", async () => {
    m = await mergeWorld();
    another(20);
    sendBack(20, { adapter: "other" });
    const first = await m.catchUp();
    expect(first.spent.by.unknown).toBe(1);
    expect(first.spent.by.plan).toBe(first.spent.usd - 1);
    await m.see(first);
    m.pass(MINUTE);
    await failRun(20, "it broke", "", 4);
    expect((await m.catchUp()).spent).toMatchObject({
      ...{ usd: 4, by: { plan: 4, money: 0, unknown: 0 } },
    });
  });
});

describe("what was spent since the last report the user has seen", FLOW, () => {
  /** $153 of it before, all told, and seen. */
  async function before() {
    m = await mergeWorld();
    await m.w.review(); // $3
    another(20, "awaiting_approval", "approved", "running"); // $1
    await failRun(20, "it broke", "", 149);
    const first = await m.catchUp();
    expect(first.spent.usd).toBe(153);
    await m.see(first);
    m.pass(MINUTE);
  }
  const spent = async () => {
    const { usd, by } = (await m.catchUp()).spent;
    return { usd, ...by };
  };

  it.each([
    [
      "when an agent's cost_kind has changed since",
      (text: string) => text.replace(/cost_kind: plan_share/, "cost_kind: real_money"),
      { money: 1, unknown: 0 },
    ],
    [
      "of no known kind, when the settings can't be read",
      () => "agents: nonsense\n",
      { money: 0, unknown: 1 },
    ],
  ])("is only that, %s", async (_, change, by) => {
    await before();
    const registry = m.w.file("agents.yaml");
    await writeFile(registry, change(await readFile(registry, "utf8")));
    await failRun(20, "it broke", "", 1);
    expect(await spent()).toEqual({ usd: 1, plan: 0, ...by });
  });

  it("is only that, of no known kind, after a report in an older iStack's form", async () => {
    await before();
    const db = new DatabaseSync(m.w.file("conductor.db"));
    db.prepare("UPDATE catch_ups SET report = ?").run(
      JSON.stringify({ id: "old", waiting: [], stopped: [], failed: [] }),
    );
    db.close();
    await failRun(20, "it broke", "", 1);
    expect(await spent()).toEqual({ usd: 1, plan: 0, money: 0, unknown: 1 });
  });

  it("is a run's later part when it was going as that one was made", async () => {
    m = await mergeWorld();
    another(20, "awaiting_approval", "approved", "running");
    const key = { repo: FAKE_REPO, number: 20, attempt: 2 };
    m.w.inStore((store) => {
      const [run] = store.attempts(FAKE_REPO, 20);
      if (!run) throw new Error("no run to copy");
      store.startAttempt({ ...run, attempt: 2, started_at: m.now().toISOString() });
      store.setAttemptUsd(key, 5);
    });
    await m.see(await m.catchUp());
    m.pass(MINUTE);
    const end = { outcome: "failed", reason: "it broke", pr: null, usd: 7 } as const;
    m.w.inStore((store) => store.endAttempt(key, { ...end, ended_at: m.now().toISOString() }));
    expect(await spent()).toEqual({ usd: 2, plan: 2, money: 0, unknown: 0 });
  });
});

describe("an unread report", FLOW, () => {
  const behind = async () =>
    ((await m.ask("GET", ROUTES.catchUp)).body as CatchUpAnswer).behind ?? false;

  it("is behind once a PR is finished, which is news though no ticket moved", async () => {
    m = await mergeWorld([], { registry: (text) => switchReviews(text, false) });
    m.w.github.ci = "pending";
    await m.w.review();
    await m.see(await m.catchUp());
    m.pass(MINUTE);
    const evening = await m.catchUp("session_end");
    expect(evening).toMatchObject({ empty: true, waiting: [] });
    expect(await behind()).toBe(false);
    m.w.github.ci = "green";
    await m.w.review();
    expect(await behind()).toBe(true);
    const night = await catchUp(source(), "night_end");
    expect(night).toMatchObject({ empty: false, waiting: [{ number: TICKET, for: "check" }] });
    expect(night.summary).toMatch(/^1 waits for you \(1 finished\);/);
    await m.see(night);
    m.pass(MINUTE);
    expect(await m.catchUp()).toMatchObject({ empty: true, waiting: [{ number: TICKET }] });
  });

  it("is behind when it was made without GitHub, until one is made with it", async () => {
    m = await mergeWorld();
    await m.w.review();
    m.offline();
    const evening = await m.catchUp("session_end");
    expect(evening.stale).not.toBeNull();
    expect(await behind()).toBe(true);
    m.pass(MINUTE);
    expect(await catchUp(source(), "night_end")).toEqual(evening); // it would know no better
    m.online();
    const night = await catchUp(source(), "night_end");
    expect(night).toMatchObject({ stale: null, waiting: [{ recommended: { pick: "Merge it." } }] });
    expect(await behind()).toBe(false);
  });

  it("is behind once a PR it called ready has gained conflicts", async () => {
    m = await mergeWorld();
    await m.w.review();
    await m.set("on");
    const evening = await m.catchUp("session_end");
    expect(evening).toMatchObject({ waiting: [], ready: [{ number: TICKET }] });
    expect(await behind()).toBe(false);
    m.w.github.pr.mergeable = "CONFLICTING";
    // A night's end asks GitHub itself, also before the engine has looked at merging it.
    const night = await catchUp(source(), "night_end");
    expect(night).toMatchObject({
      ready: [
        { number: TICKET, next: expect.stringMatching(/clashes .*: its agent settles that/) },
      ],
      waiting: [],
    });
    m.w.github.pr.mergeable = "MERGEABLE";
    expect((await m.catchUp()).waiting).toEqual([]);
    m.w.github.pr.mergeable = "CONFLICTING";
    await m.merges.poll();
    expect(await behind()).toBe(true);
  });

  it("is behind once it is some minutes old: GitHub may show what no record here does", async () => {
    m = await mergeWorld();
    await m.w.review();
    await m.set("off");
    await m.catchUp("session_end");
    m.pass(9 * MINUTE);
    expect(await behind()).toBe(false);
    m.pass(2 * MINUTE);
    expect(await behind()).toBe(true);
  });
});

describe("since the user last looked", FLOW, () => {
  const answered = async () => (await m.ask("GET", ROUTES.catchUp)).body as CatchUpAnswer;

  it("covers a night across midnight and a restart, whatever reports were made in it", async () => {
    m = await mergeWorld();
    const evening = await m.catchUp();
    await m.see(evening);
    m.pass(HOUR);
    another(20, "merged");
    expect((await m.catchUp("session_end")).seen).toBe(false); // the app quits, unread
    await m.restart();
    m.pass(24 * HOUR); // past midnight, whenever this runs
    another(21, "merged");
    await catchUp(source(), "night_end");
    await m.restart();
    m.pass(HOUR);
    another(22, "merged");
    const morning = await m.catchUp();
    expect(numbers(morning.shipped)).toEqual([20, 21, 22]);
    expect(morning).toMatchObject({ since: evening.made_at, empty: false });
    expect(morning.made_at.slice(0, 10)).not.toBe(evening.made_at.slice(0, 10));
  });

  it("says when the unread one is from before more happened, and not when it isn't", async () => {
    m = await mergeWorld();
    another(20, "awaiting_approval");
    const made = await m.catchUp("session_end");
    expect(await answered()).toEqual({ report: made });
    await m.restart();
    m.pass(HOUR);
    move(20, "approved", "running", "in_review", "merged");
    expect(await answered()).toEqual({ report: made, behind: true });
    const seen = await m.see(made);
    expect(await answered()).toEqual({ report: seen }); // read: the window asks for a new one anyway
  });

  it("says a quiet night in one line", async () => {
    m = await mergeWorld();
    move(TICKET, "merged");
    await m.see(await m.catchUp());
    m.pass(9 * HOUR);
    const quiet = await m.catchUp();
    expect(quiet).toMatchObject({ empty: true, spent: { usd: 0 } });
    expect(quiet.summary).toBe("Nothing happened since your last report.");
    expect(everywhere(quiet)).toEqual([]);
  });

  it("tells again what a report in an older iStack's form told, as this one can't show it", async () => {
    m = await mergeWorld();
    another(20, "merged");
    const db = new DatabaseSync(m.w.file("conductor.db"));
    const old = JSON.stringify({ id: "old", summary: "1 merged.", stopped: [], failed: [] });
    db.prepare(
      "INSERT INTO catch_ups (id, repo, made_at, report, spent) VALUES ('old', ?, ?, ?, 1)",
    ).run(FAKE_REPO, m.now().toISOString(), old);
    db.close();
    expect(await answered()).toEqual({ report: null });
    m.pass(MINUTE);
    expect(numbers((await m.catchUp()).shipped)).toEqual([20]);
  });

  it("is kept so that an older iStack can still draw it, after this one is taken back", async () => {
    m = await mergeWorld();
    another(20, "needs_user");
    const made = await m.catchUp();
    expect(await m.lastReport()).toEqual(made); // with nothing in it for the older one
    const db = new DatabaseSync(m.w.file("conductor.db"));
    const { report } = db.prepare("SELECT report FROM catch_ups").get() as { report: string };
    db.close();
    const lists = { merged: [], shipped: [], stopped: [], failed: [], working: [{}] };
    expect(JSON.parse(report)).toMatchObject({ id: made.id, ...lists, waiting: [{ number: 20 }] });
  });
});

describe("made by the engine itself", FLOW, () => {
  it("needs no server and no window, only one call, and runs no agent", async () => {
    m = await mergeWorld();
    await m.w.review();
    await m.set("off");
    const { runs } = m.w;
    const before = runs.length;
    const made = await catchUp(source(), "night_end");
    expect(made).toMatchObject({ reason: "night_end", seen: false, empty: false, stale: null });
    expect(made.waiting).toMatchObject([{ number: TICKET, recommended: { pick: "Merge it." } }]);
    expect(await m.lastReport()).toEqual(made); // for the next window to offer
    expect([runs.length, m.seen.length]).toEqual([before, 1]); // no run, and only the first review
    // Only the engine may say that a night ended.
    expect((await m.ask("POST", ROUTES.catchUp, { reason: "night_end" })).status).toBe(400);
  });

  it("as a night ends with nothing new, leaves the unread one", async () => {
    m = await mergeWorld();
    const first = await catchUp(source(), "night_end");
    m.pass(HOUR);
    expect(await catchUp(source(), "night_end")).toEqual(first);
    another(20, "awaiting_approval");
    m.pass(HOUR);
    expect((await catchUp(source(), "night_end")).id).not.toBe(first.id);
  });

  it("still names no agent raw when the settings that name them can't be read", async () => {
    m = await mergeWorld();
    another(20, "awaiting_approval", "approved", "running");
    await failRun(20, "claude-code broke");
    const { registryFile, settingsFile } = m.w.runner.deps;
    const input = await routingInput(registryFile, settingsFile);
    await writeFile(registryFile, "agents: nonsense\n");
    const store = openStore(m.w.file("conductor.db"));
    const deps = { ...source(), input, now: m.now };
    const whole = await makeCatchUp(store, "night_end", deps);
    store.close();
    const { stuck, spent } = await catchUp(source(), "night_end");
    expect(stuck).toEqual(whole.stuck);
    expect(spent.by).toMatchObject({ plan: 0, unknown: spent.usd });
  });
});
