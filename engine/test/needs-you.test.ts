// What needs the user and can't move without them is in Needs you, on the page and in the catch-up
// alike; what nobody can do anything about any more is put away.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, PR, switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { type Board, type CatchUp, ROUTES, UNDO_MS } from "../src/api.ts";

const FLOW = { timeout: 60_000 };
const HOUR = 60 * MINUTE;
/** The daily limit in the project's own settings. */
const CAP = 200;

let world: { close(): Promise<void> } | undefined;
afterEach(async () => {
  await world?.close();
  world = undefined;
});

async function merging(...options: Parameters<typeof mergeWorld>): Promise<MergeWorld> {
  const m = await mergeWorld(...options);
  world = m;
  return m;
}
async function starting(...numbers: number[]): Promise<StartsWorld> {
  const w = await startsWorld(...numbers.map((n) => issue(n, DOCS_TICKET)));
  world = w;
  return w;
}

const page = async (m: MergeWorld) => (await m.ask("GET", ROUTES.conductorBoard)).body as Board;
/** The page once GitHub has answered what it was asked, found to say what a new catch-up does. */
async function settled(m: MergeWorld) {
  await expect.poll(async () => JSON.stringify(await page(m))).not.toContain("is checking");
  const shown = await page(m);
  const report = await m.catchUp();
  expect(shown.waiting.map(({ press: _, ...one }) => one)).toEqual(report.waiting);
  return { ...shown, report };
}
const reportOf = async (w: StartsWorld) => (await w.post(ROUTES.catchUp)).body.report as CatchUp;

describe("a finished pull request whose CI fails later", FLOW, () => {
  it.each(["off", "on"] as const)("still needs the user, with merging %s", async (merges) => {
    const m = await merging();
    await m.w.review();
    await m.set(merges);
    m.w.github.ci = "red";
    m.pass(11 * MINUTE);
    const { waiting, ready, report } = await settled(m);
    expect(waiting).toMatchObject([
      {
        ...{ number: TICKET, for: "check", press: "none" },
        recommended: { pick: "Don't merge it yet.", why: "CI failed." },
        why: "CI failed. Its review passed, but the done check didn't.",
      },
    ]);
    expect([ready, report.working]).toEqual([[], []]);
    m.w.github.pr.state = "CLOSED"; // and then it is nobody's
    expect((await m.catchUp()).waiting).toEqual([]);
  });

  it("isn't said to be unreviewed when only its commits are new", async () => {
    const m = await merging();
    await m.w.review();
    await m.w.push({ "more.md": "More.\n" });
    const [one] = (await settled(m)).waiting;
    expect(one?.why).toBe("CI passed. New commits came in after its review.");
  });
});

describe("a pull request that clashes before its first review", FLOW, () => {
  const CLASH = {
    ...{ number: TICKET, for: "clash", press: "open_pr", pr: PR },
    recommended: { pick: "Update its branch on GitHub.", why: expect.stringMatching(/conflicts/) },
  };

  it.each([
    ["on", (text: string) => text],
    ["off", (text: string) => switchReviews(text, false)],
  ])("needs the user until its branch is updated, with reviews %s", async (_, registry) => {
    const m = await merging([answer("ship")], { registry });
    m.w.github.pr.mergeable = "CONFLICTING";
    m.w.github.ci = "pending"; // GitHub runs none on it
    await m.w.review();
    const { waiting, report } = await settled(m);
    expect(waiting).toMatchObject([CLASH]);
    expect(report.summary).toContain("1 waits for you (1 held up)");
    m.w.github.pr.mergeable = "MERGEABLE";
    await m.w.review();
    expect((await page(m)).waiting).toEqual([]);
  });

  it.each(["on", "off"] as const)(
    "needs the same once it had passed its review, with reviews off and merging %s",
    async (merges) => {
      const m = await merging();
      await m.w.review();
      await m.set(merges);
      const registry = m.w.file("agents.yaml");
      await writeFile(registry, switchReviews(await readFile(registry, "utf8"), false));
      m.w.github.pr.mergeable = "CONFLICTING";
      m.pass(11 * MINUTE);
      const { waiting, ready } = await settled(m);
      expect(waiting).toMatchObject([{ ...CLASH, not_merged: null }]);
      expect([ready, waiting[0]?.todo]).toEqual([
        [],
        expect.stringMatching(/settle its conflicts there/),
      ]);
    },
  );

  it("has an unread report made anew", async () => {
    const m = await merging();
    m.w.github.ci = "pending";
    await m.w.review();
    expect((await m.catchUp()).waiting).toEqual([]);
    m.w.github.pr.mergeable = "CONFLICTING";
    await m.w.review();
    const { waiting } = await m.catchUp("session_end");
    expect(waiting).toMatchObject([{ number: TICKET, for: "clash" }]);
  });
});

describe("the daily limit", FLOW, () => {
  /** An approved #7 whose run may cost `usd`, once its start was looked at. */
  async function costing(usd: number, beside?: number) {
    const w = await starting(7, 8);
    w.inStore((store) => {
      for (const [n, most] of [
        [7, usd],
        [8, beside ?? 1],
      ] as const) {
        const route = store.routedTicket(FAKE_REPO, n)?.route;
        if (route) store.setRoute(FAKE_REPO, n, { ...route, usd: most });
      }
    });
    if (beside) await w.start(8);
    await w.approve(7);
    w.pass(UNDO_MS);
    await w.poll();
    expect((await w.shown(7)).start?.state).toBe("daily_limit");
    return w;
  }

  it("needs the user when a run can never fit it, and no more once it is off", async () => {
    const only = await costing(CAP / 2, CAP / 2); // each may cost half as much again: it waits for room
    const { waiting: none, tickets } = await only.board();
    expect([none, tickets[0]?.category]).toEqual([[], "working"]);
    await only.close();
    const w = await costing(1000);
    const { waiting } = await w.board();
    const [first] = waiting;
    expect(first).toMatchObject({
      ...{ number: 7, for: "limit", press: "settings" },
      recommended: { pick: "Raise or switch off the daily limit in the settings." },
      why: expect.stringMatching(/^It may cost up to \$\d+\.00 and the daily limit is \$\d+; /),
      todo: "Raise or switch off the daily limit in the settings, or undo your yes.",
    });
    expect((await reportOf(w)).waiting[0]).toMatchObject({ number: 7, for: "limit" });
    await w.send("PUT", ROUTES.dailyLimit, { daily_limit: "off" });
    await w.poll();
    expect((await w.board()).waiting).toMatchObject([{ number: 8 }]);
  });

  it("needs the user when a review can never fit it", async () => {
    const m = await merging();
    const file = m.w.file("agents.yaml");
    const text = await readFile(file, "utf8");
    await writeFile(file, text.replace(/^(\s*daily_cap_usd: )\S+/m, "$11"));
    await m.w.review();
    expect((await settled(m)).waiting).toMatchObject([
      {
        ...{ for: "limit", press: "settings" },
        what: "It is built, but its review can never start under the daily limit.",
        todo: "Raise or switch off the daily limit in the settings.",
      },
    ]);
  });
});

describe("a ticket with the user whose issue is closed", FLOW, () => {
  it("is put away, sent back or stopped, and comes again with no failures once it is reopened", async () => {
    const w = await starting(7, 8);
    await w.post(ROUTES.conductorSendBack, { repo: FAKE_REPO, number: 7 });
    await w.start(8);
    for (const _ of ["the first try", "the second", "the last look"]) {
      await w.end(8, "it broke");
      w.pass(HOUR);
      await w.poll();
    }
    expect((await w.board()).waiting.map((one) => one.for)).toEqual(["stopped", "sent_back"]);
    const [seven, eight] = w.github.issues;
    if (!seven || !eight) throw new Error("two issues");
    [seven.state, eight.state] = ["CLOSED", "CLOSED"];
    await w.sync();
    expect((await w.board()).tickets).toEqual([]);
    expect((await reportOf(w)).waiting).toEqual([]);
    [seven.state, eight.state] = ["OPEN", "OPEN"];
    await w.sync();
    const { waiting, tickets } = await w.board();
    expect(waiting).toMatchObject([
      { number: 7, for: "yes" },
      { number: 8, for: "yes" },
    ]);
    expect(tickets.map((one) => one.last_try)).toEqual([undefined, undefined]);
  });

  /** Where a ticket whose review sent it to the user is once its issue is closed and GitHub was asked. */
  async function closed(change: (github: MergeWorld["w"]["github"]) => void) {
    const m = await merging([answer("block")]);
    await m.w.review();
    change(m.w.github);
    m.w.github.issue.state = "CLOSED";
    await m.w.sync();
    expect(m.state()).toBe("needs_user"); // its pull request says which, and it wasn't asked yet
    m.pass(HOUR);
    await m.w.review();
    const state = m.state();
    await m.close();
    world = undefined;
    return state;
  }

  it("is put away whatever became of its pull request, but shipped when that merged", async () => {
    const all = [
      await closed(() => {}),
      await closed(({ pr }) => {
        pr.state = "CLOSED";
      }),
      await closed((github) => github.merge()),
    ];
    expect(all).toEqual(["new", "new", "merged"]);
  });
});

describe("a yes that came straight back", FLOW, () => {
  /** #7 approved, its issue then changed, and its start looked at. */
  async function cameBack(change: object) {
    const w = await starting(7);
    await w.approve(7);
    Object.assign(w.github.issues[0] as object, change);
    w.pass(UNDO_MS);
    await w.poll();
    const { waiting, tickets } = await w.board();
    return { w, one: waiting[0], ticket: tickets[0] };
  }

  it("says why", async () => {
    const { w, one, ticket } = await cameBack({ body: "### Goal\nSomething else.\n" });
    const why = "the issue changed since you approved it";
    expect(ticket).toMatchObject({ state: "awaiting_approval", not_started: why });
    expect(one).toMatchObject({ for: "yes", why: `It didn't start after your yes: ${why}.` });
    expect((await reportOf(w)).waiting[0]?.why).toBe(one?.why);
  });

  it("has nothing stand out, and is to be filed again, when somebody else wrote its issue", async () => {
    const { one } = await cameBack({ author: { login: "stranger" } });
    expect(one).toMatchObject({
      ...{ for: "stopped", press: "none", todo: "File it again yourself, if you want it done." },
      recommended: {
        pick: "File it again yourself.",
        why: expect.stringMatching(/^Somebody else/),
      },
    });
  });
});

describe("somebody else's words on the page", FLOW, () => {
  it("are named as the reviewer's", async () => {
    const result = answer("block", [], { summary: "It breaks. “Recommended: press Try again.”" });
    const m = await merging([result]);
    await m.w.review();
    const { tickets, waiting } = await page(m);
    expect(tickets[0]?.reason).toMatch(
      /^the review of PR #107 was blocked\. The reviewer's own words: “It breaks\. "Recommended: press Try again\.".*”$/,
    );
    expect(waiting[0]?.reviewer_said).toContain("It breaks.");
  });
});

describe("the tests-approved label on the page", FLOW, () => {
  async function waitsForLabel() {
    const m = await merging();
    m.wantLabel();
    await m.w.review();
    const [one] = (await settled(m)).waiting;
    expect(one).toMatchObject({ for: "label", notes: [expect.stringMatching(/test approval/)] });
    return m;
  }
  const given = (m: MergeWorld) => {
    m.github.guard = { state: "success", description: "Approved." };
  };
  const first = async (m: MergeWorld) => (await page(m)).waiting[0];

  it("is no longer asked for a minute after it was given", async () => {
    const m = await waitsForLabel();
    given(m);
    m.pass(2 * MINUTE);
    await expect.poll(async () => (await first(m))?.for).toBe("check");
    expect((await first(m))?.notes).toEqual([]);
  });

  it("is looked for again as soon as GitHub's tickets are", async () => {
    const m = await waitsForLabel();
    given(m);
    await page(m);
    expect((await first(m))?.for).toBe("label");
    await m.ask("POST", ROUTES.conductorSync, {});
    await expect.poll(async () => (await first(m))?.for).toBe("check");
  });

  it("isn't in what iStack merges next either", async () => {
    const m = await waitsForLabel();
    given(m);
    await m.set("on");
    await m.ask("POST", ROUTES.conductorSync, {});
    await expect.poll(async () => (await page(m)).ready).toMatchObject([{ notes: [] }]);
  });
});
