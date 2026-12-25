// How autopilot reads why a pull request isn't merged (engine/src/conductor/autopilot-work.ts): it goes by
// the sentences that other files write, so each comes from where it is written. And what it does with a
// ticket that waits for another one, whoever that one is up to.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { seededReview, seedInReview } from "../../test-support/review-seed.ts";
import { type Standing, standing, type WorkFacts } from "../src/conductor/autopilot-work.ts";
import { CONFLICTS, clashOf } from "../src/conductor/clashes.ts";
import { NO_GROUP } from "../src/conductor/group.ts";
import {
  BEFORE_BASES,
  DRAFT,
  EDITED,
  elsewhere,
  GOING_IN,
  MISSED,
  OTHER_BRANCH,
  TOO_MANY,
  WORKING_IT_OUT,
} from "../src/conductor/merges.ts";
import { alwaysAsks, PUSHED, risky } from "../src/conductor/pr-waits.ts";
import type { ChangedFile } from "../src/conductor/risk.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";
import { heldByChecks } from "../src/conductor/switched-off.ts";
import { afterWhy, recheckOf, riskStep } from "../src/conductor/turns.ts";
import type { ReviewResult } from "../src/review/result.ts";

const HEAD = "a".repeat(40);
const NOW = new Date("2026-12-24T03:00:00Z");
const at = NOW.toISOString();
const FACTS: WorkFacts = {
  ...{ limits: {} as never, cloud: undefined, now: NOW, main: null },
  ...{ reviews: true, merges: true, undoes: true },
  reviewUsd: () => ({ most: 0, least: 0 }),
};

let store: TicketStore;
beforeEach(() => {
  store = openStore(":memory:");
});
afterEach(() => store.close());

const key = (number: number) => ({ repo: FAKE_REPO, number });
const ship: ReviewResult = {
  ...{ verdict: "ship", criteria: [], findings: [], summary: "Fine.", adapter: "claude" },
  ...{ reviewedHead: HEAD, model: "m", costUsd: 1, minutes: 1 },
};
/** A ticket whose pull request passed its review and isn't merged, for that reason. */
function finished(number: number, why: string, held = true) {
  seedInReview(store, FAKE_REPO, "/none", number, `Ticket ${number}`);
  store.setBody(FAKE_REPO, number, "Do it.");
  store.approveBody(FAKE_REPO, number);
  const review = { ...seededReview(FAKE_REPO, number, HEAD), base: "main" };
  store.startReview(review, 0);
  store.endReview(review, { result: ship, comment: "posted", usd: 1, ended_at: at });
  says(number, why, held);
}
const says = (number: number, why: string, held = true) =>
  store.putMerge({
    ...{ ...key(number), pr: number + 100, head: HEAD, state: "waiting", why, held },
    ...{ claimed_at: null, proof: null, ready: !held, tries: 0, next_at: at },
  });
const cover = (...numbers: number[]) =>
  store.startAutopilot({ id: "a", repo: FAKE_REPO, on_at: at, bed: true, words: null }, numbers);
function stands(number: number, facts: Partial<WorkFacts> = {}): Standing {
  const ticket = store.routedTicket(FAKE_REPO, number);
  if (!ticket) throw new Error("no ticket");
  return standing(store, ticket, { ...FACTS, ...facts });
}

const page: ChangedFile = { filename: "page.md", status: "modified", patch: "@@" } as ChangedFile;
/** What clashes.ts says of a pull request that #105 changes a file of, too. */
const clash = async (others: "earlier" | "left") => {
  const gh = async () => JSON.stringify({ state: "OPEN" });
  const both = { earlier: [], left: [], [others]: [{ pr: 105, number: 5 }] };
  const said = await clashOf(gh, { repo: FAKE_REPO, files: [page] }, both, async () => [page]);
  return (said.waits ?? said.left) as string;
};
/** What turns.ts says once the check of #107 counts no more, after it was checked `times` again. */
function recheck(standing: object, { own = true, times = 0 } = {}): string {
  const number = 20 + store.tickets().length;
  seedInReview(store, FAKE_REPO, "/none", number, "One checked again");
  const mine = { repo: FAKE_REPO, number, pr: number + 100, head: HEAD, attempt: 1 };
  if (own) store.keepOwnCommit(key(number), HEAD, null);
  for (let one = 0; one < times; one++)
    store.keepRetest({ ...mine, head: `${one}`.repeat(40), tip: "", why: "", at });
  const moved = "#5 changed page.md";
  return recheckOf(store, mine, { moved, base: "main", ahead: true, ...standing } as never).why;
}
/** What pr-waits.ts says of one that GitHub doesn't show all of. */
function unshown(): string {
  const tests = { changes: { guarded: [], all: true }, needs: false, person: false } as never;
  const files = [{ filename: "a.bin", status: "modified", changes: 0 } as ChangedFile];
  const asked = { repo: FAKE_REPO, pr: 107, tests, labels: [], agreed: "", now: "", body: "" };
  return alwaysAsks(store, { ...asked, files }).why as string;
}
/** What turns.ts says of one whose check found nothing that makes it safe, checked for that before or not. */
function unsafe(had: boolean): string {
  if (had) seedInReview(store, FAKE_REPO, "/none", 9, "One checked for that");
  if (had) store.keepRiskCheck({ ...key(9), head: HEAD, risk: "medium" });
  const review = { ...key(9), head: HEAD, result: null } as never;
  return riskStep(store, review, { level: "medium", raised: null })?.why as string;
}
const off = (...what: string[]) => ({ off: what.map((one) => ({ what: one, since: at })) });

it("tells what only the user can end from what passes by itself, by each reason as it is written", async () => {
  const reasons: [Standing, string, string | null][] = [
    ["theirs", "a draft", DRAFT],
    ["theirs", "into another branch", `${elsewhere("next")}main`],
    ["theirs", "from another branch", OTHER_BRANCH],
    ["theirs", "beside one that nobody works on", await clash("left")],
    ["theirs", "more files than GitHub lists", TOO_MANY],
    ["theirs", "a review of before", BEFORE_BASES],
    ["theirs", "what GitHub doesn't show", unshown()],
    ["theirs", "a branch with what was dropped", recheck({ dropped: "kept" })],
    ["theirs", "nothing newer to check it with", recheck({ ahead: false })],
    ["theirs", "a branch the user pushed to", recheck({}, { own: false })],
    ["theirs", "checked again three times", recheck({}, { times: 3 })],
    ["theirs", "no proof that it is safe, twice", unsafe(true)],
    ["theirs", "a commit of the user's", PUSHED],
    ["theirs", "a ticket that changed", EDITED],
    ["theirs", "an answer that couldn't be made", MISSED],
    ["theirs", "high risk", risky({ level: "high", raised: null })],
    ["theirs", "no risk label", risky({ level: null, raised: null })],
    ["theirs", "a check that is off", heldByChecks({ ...off("CI"), unread: null })],
    ["theirs", "two checks that are off", heldByChecks({ ...off("CI", "x"), unread: null })],
    ["outside", "checks unread", heldByChecks({ ...off(), unread: { why: "no", since: at } })],
    [
      "outside",
      "high risk, before the group",
      risky({ level: "high", raised: `it is${NO_GROUP}` }),
    ],
    ["outside", "to be checked again", recheck({}, { times: 1 })],
    ["outside", "conflicts, which its agent settles", CONFLICTS],
    ["outside", "GitHub at work", WORKING_IT_OUT],
    ["outside", "another merge", GOING_IN],
  ];
  finished(7, "");
  const read = reasons.map(([, what, why]) => {
    says(7, why as string);
    return [stands(7), what, why];
  });
  expect(read).toEqual(reasons);
});

it("waits for the turn of a covered one only while that is in review and not the user's", () => {
  finished(5, "GitHub is still working out whether it can merge", false);
  finished(7, afterWhy({ ...key(5), pr: 105, head: HEAD }), false);
  expect(stands(7)).toBe("outside"); // that turn ends by itself
  cover(5, 7);
  expect(stands(7)).toBe("behind");
  says(5, PUSHED);
  expect(stands(7)).toBe("outside");
  says(5, "", false);
  store.setState(FAKE_REPO, 5, "approved", NOW); // back with its agent
  expect(store.isCovered(key(5))).toBe(true);
  expect(stands(7)).toBe("outside");
});

describe("one behind another that autopilot doesn't cover", () => {
  beforeEach(async () => {
    finished(7, await clash("earlier"));
    cover(7);
  });

  it("goes on only while iStack works on that and is to merge it", () => {
    finished(5, "GitHub is still working out whether it can merge", false);
    expect(stands(7)).toBe("outside");
    says(5, CONFLICTS); // its agent settles those
    expect(stands(7)).toBe("outside");

    // Nobody but the user would merge either.
    for (const facts of [{ undoes: false }, { reviews: false }, { main: "theirs" as const }])
      expect([facts, stands(7, facts)]).not.toEqual([facts, "outside"]);
    for (const why of [DRAFT, PUSHED, `${elsewhere("next")}main`]) {
      says(5, why);
      expect(stands(7)).toBe("behind");
    }
    says(5, CONFLICTS);
    store.setState(FAKE_REPO, 5, "needs_user", NOW);
    expect(stands(7)).toBe("behind");
  });

  it("ends when that one is high risk, which only the user merges, however far it is", () => {
    finished(5, "GitHub is still working out whether it can merge", false);
    expect(stands(7)).toBe("outside");
    store.raiseRisk(key(5), "it changes engine/src/settings.ts, which is high risk");
    expect(stands(7)).toBe("behind");
  });

  it("goes by what that one waits for in turn, and never round in circles", async () => {
    finished(
      5,
      "PR #104 (ticket #4) was opened first and changes page.md too, so it waits for that one to merge",
    );
    finished(4, "", false);
    expect(stands(7)).toBe("outside");
    says(4, DRAFT);
    expect(stands(7)).toBe("behind");
    says(4, (await clash("earlier")).replace("(ticket #5)", "(ticket #7)"));
    expect(stands(7)).toBe("behind");
  });

  it("waits for tomorrow with one that does, so that the Mac may sleep", () => {
    seedInReview(store, FAKE_REPO, "/none", 5, "Ticket 5"); // not reviewed yet
    store.setAttemptUsd({ ...key(5), attempt: 1 }, 6);
    const day = {
      limits: { daily_cap_usd: 10, hard_multiplier: 1 } as never,
      now: new Date(store.attempts(FAKE_REPO, 5)[0]?.started_at ?? ""),
    };
    expect(stands(7, { ...day, reviewUsd: () => ({ most: 5, least: 5 }) })).toBe("tomorrow");
    expect(stands(7, { ...day, reviewUsd: () => ({ most: 5, least: 1 }) })).toBe("perhaps");
    expect(stands(7, { ...day, reviewUsd: () => ({ most: 11, least: 11 }) })).toBe("behind"); // no day has that
  });
});
