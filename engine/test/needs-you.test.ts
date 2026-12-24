// What needs the user and can't move without them is in Needs you, on the page and in the catch-up
// alike; what nobody can do anything about any more is put away.
import { readFile, writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, switchReviews, TICKET } from "../../test-support/review-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import {
  type Board,
  type CatchUp,
  ROUTES,
  type Ticket,
  type TicketState,
  UNDO_MS,
} from "../src/api.ts";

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
/** Switches the automatic reviews off, and with them what settles a clash. */
async function reviewsOff(m: MergeWorld) {
  const registry = m.w.file("agents.yaml");
  await writeFile(registry, switchReviews(await readFile(registry, "utf8"), false));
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

describe("a pull request that gets a conflict after its review", FLOW, () => {
  const CLASH = {
    ...{ number: TICKET, for: "clash", press: "open_pr", pr: PR },
    what: "It is built, but it clashes with other work, so it can't be merged.",
    recommended: { pick: "Update its branch on GitHub.", why: expect.stringMatching(/conflicts/) },
  };

  it.each([
    ["off", false],
    ["on", false],
    ["off", true],
    ["on", true],
  ] as const)("needs the user, with merging %s and the label wanted: %s", async (merges, label) => {
    const m = await merging();
    if (label) m.wantLabel();
    await m.w.review();
    await m.set(merges);
    m.w.github.pr.mergeable = "CONFLICTING";
    await m.merges.poll();
    await reviewsOff(m); // else its agent settles it
    m.pass(11 * MINUTE);
    const { waiting, ready } = await settled(m);
    expect(waiting).toMatchObject([CLASH]);
    expect(ready).toEqual([]);
    m.offline(); // what the last look at merging it kept is enough
    const [kept] = (await m.catchUp()).waiting;
    if (merges === "on") expect(kept?.for).toBe("clash");
    m.online();
    m.w.github.pr.mergeable = "MERGEABLE";
    m.pass(11 * MINUTE);
    const after = await settled(m);
    if (label) expect(after.waiting).toMatchObject([{ for: "label" }]);
    else expect([...after.waiting, ...after.ready]).toMatchObject([{ number: TICKET }]);
    expect(after.waiting.map((one) => one.for)).not.toContain("clash");
  });
});

describe("one whose agent settles it, as reviews are on", FLOW, () => {
  const agents = expect.stringMatching(/^It clashes with .*: its agent settles that next/);

  it.each(["off", "on"] as const)("is nothing for the user, with merging %s", async (switched) => {
    const m = await merging();
    await m.w.review();
    await m.set(switched);
    m.w.github.pr.mergeable = "CONFLICTING";
    await m.merges.poll();
    m.pass(11 * MINUTE);
    const { waiting, ready } = await settled(m);
    expect([waiting, ready]).toMatchObject([[], [{ number: TICKET, next: agents }]]);
  });

  it("is theirs once reviews are paused, or it goes into another branch", async () => {
    const m = await merging();
    await m.w.review();
    m.w.github.pr.mergeable = "CONFLICTING";
    m.github.view.baseRefName = "other";
    m.pass(11 * MINUTE);
    expect((await settled(m)).waiting).toMatchObject([{ number: TICKET, for: "clash" }]);
    m.github.view.baseRefName = "main";
    m.pass(11 * MINUTE);
    expect((await settled(m)).waiting).toEqual([]);
    m.w.inStore((store) =>
      store.pauseReviews(FAKE_REPO, "a login was refused", m.now().toISOString()),
    );
    m.pass(11 * MINUTE);
    expect((await settled(m)).waiting).toMatchObject([{ number: TICKET, for: "clash" }]);
  });
});

describe("an older pull request nobody works on any more", FLOW, () => {
  /** #7 finished behind #105, of ticket #5, whose issue isn't open any more and which was put away. */
  async function behind(
    github: "closed" | "unlabelled" = "closed",
    states: readonly TicketState[] = ["needs_user", "new"],
  ) {
    const m = await merging();
    const older = { state: "OPEN", files: ["shared.md"] };
    const files = (names: string[]) => names.map((filename) => ({ filename, status: "modified" }));
    m.github.files = files(["shared.md"]);
    m.github.answer = async (args) => {
      if (args.join(" ").startsWith("pr view 105 ")) return { state: older.state };
      return /pulls\/105\/files/.test(args.join(" ")) ? [files(older.files)] : undefined;
    };
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 5, "The first");
      const {
        state: _,
        created_at: __,
        updated_at: ___,
        ...facts
      } = store.ticket(FAKE_REPO, 5) as Ticket;
      store.upsert({ ...facts, github }, m.now());
      for (const state of states) store.setState(FAKE_REPO, 5, state, m.now());
    });
    await m.w.review();
    return { m, older };
  }

  it.each([
    ["off", "closed"],
    ["on", "closed"],
    ["on", "unlabelled"],
  ] as const)(
    "is to be closed or merged first, with merging %s and its issue %s",
    async (merges, github) => {
      const { m } = await behind(github);
      await m.set(merges);
      await m.merges.poll();
      const { waiting, ready } = await settled(m);
      expect(waiting).toMatchObject([
        {
          ...{ number: TICKET, for: "clash", press: "open_first" },
          first: { pr: 105, link: `https://github.com/${FAKE_REPO}/pull/105` },
          recommended: {
            pick: "Close or merge #105 first.",
            why: "It changes shared.md too, and nobody works on it any more: ticket #5 isn't open.",
          },
        },
      ]);
      expect(ready).toEqual([]);
      expect(m.asked()).toEqual([]);
    },
  );

  it.each<[string, TicketState[]]>([
    ["in review", []],
    ["running", ["awaiting_approval", "approved", "running"]],
  ])(
    "isn't one whose ticket is still %s, though its issue is closed: it goes on",
    async (_, states) => {
      const { m } = await behind("closed", states);
      for (const merges of ["off", "on"] as const) {
        await m.set(merges);
        await m.merges.poll();
        const { waiting } = await settled(m);
        expect(waiting.filter((one) => one.first)).toEqual([]);
      }
      const shown = (await page(m)).tickets.find((one) => one.number === TICKET);
      expect(shown?.run?.merge_wait).toContain("so it waits for that one to merge");
      expect(m.asked()).toEqual([]);
    },
  );

  it("is what to settle first, before the later one's own conflicts", async () => {
    const { m } = await behind();
    m.w.github.pr.mergeable = "CONFLICTING";
    expect((await settled(m)).waiting).toMatchObject([{ for: "clash", first: { pr: 105 } }]);
  });

  it.each([
    ["it is closed", { state: "CLOSED" }],
    ["it changes other files", { files: ["other.md"] }],
  ])("holds it up no more once %s", async (_, now) => {
    const { m, older } = await behind();
    await m.set("on");
    await m.merges.poll();
    expect((await settled(m)).waiting).toMatchObject([{ for: "clash", first: { pr: 105 } }]);
    Object.assign(older, now);
    m.pass(6 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
  });
});

describe("a pull request whose review passed but whose done check didn't", FLOW, () => {
  const UNPROVEN = "- C1: `engine/test/nowhere.test.ts` shows it.";
  const FINE = { state: "success", description: "Fine." };
  /** #7 passed its review, with a criterion nothing proves and a check that failed. */
  async function unproven({ ci = "green", merges = "off" } = {}) {
    const m = await merging();
    const { github } = m.w;
    github.pr.body = github.pr.body.replace(/^- C1.*$/m, UNPROVEN);
    expect(github.pr.body).toContain(UNPROVEN);
    guardSays(m, { state: "failure", description: "HTTP 500" });
    await m.w.review();
    await m.set(merges as "off" | "on");
    if (ci !== "green") {
      github.ci = ci as "pending";
      await looksAgain(m);
    }
    return m;
  }
  function guardSays(m: MergeWorld, guard: typeof FINE) {
    m.github.guard = guard;
    m.w.github.guard = guard;
  }
  /** The done check looks again. */
  async function looksAgain(m: MergeWorld) {
    m.pass(6 * MINUTE); // sooner than an unread report is made anew anyway
    await m.w.review();
  }

  it.each(["off", "on"])(
    "needs the user while a check that failed keeps it from being done, with merging %s",
    async (merges) => {
      const m = await unproven({ merges });
      const { waiting, report } = await settled(m);
      expect(waiting).toMatchObject([
        {
          ...{ number: TICKET, for: "unproven", press: "open_pr", pr: PR },
          recommended: { pick: "Look at what isn't proven first." },
          why: "Its review passed, but it isn't ready: test-guard hasn't passed on the head (failure): HTTP 500; C1 is unproven: engine/test/nowhere.test.ts: not in the head commit.",
        },
      ]);
      expect(report.working).toEqual([]);
      m.offline(); // the done check's own words are kept
      expect((await m.catchUp()).waiting).toMatchObject([{ for: "unproven" }]);
      m.online();
      // The check passes when run again: what nobody proved is the user's for good.
      guardSays(m, FINE);
      await looksAgain(m);
      expect(m.state()).toBe("needs_user");
      const after = await settled(m);
      expect(after.waiting).toMatchObject([{ number: TICKET, for: "stopped" }]);
      expect(after.waiting[0]?.why).toContain("C1 is unproven");
    },
  );

  it("isn't the user's yet while it clashes, which its agent settles first", async () => {
    const m = await unproven({ merges: "on" });
    guardSays(m, FINE);
    m.w.github.pr.mergeable = "CONFLICTING";
    m.pass(11 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("in_review");
    m.w.github.pr.mergeable = "MERGEABLE";
    m.pass(11 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("needs_user");
  });

  it("goes on while its checks still run, and an unread report is made anew once they don't", async () => {
    const m = await unproven({ ci: "pending" });
    const before = await settled(m);
    expect(before.waiting).toEqual([]);
    expect(before.report.working).toMatchObject([{ number: TICKET }]);
    m.w.github.ci = "green";
    await looksAgain(m);
    expect(m.state()).toBe("in_review");
    expect((await m.catchUp("session_end")).waiting).toMatchObject([{ for: "unproven" }]);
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
