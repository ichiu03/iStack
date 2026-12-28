// Whether the group passed a pull request at one commit (groupPassed), which a switch that merges
// high-risk work asks; and that the lists of what judges a change hold the code that says so.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import {
  changed,
  crashes,
  type GroupWorld,
  groupWorld,
  PLAIN,
} from "../../test-support/group-world.ts";
import { onPlant, plantedWorld } from "../../test-support/planted-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { seededReview } from "../../test-support/review-seed.ts";
import { answer, PR } from "../../test-support/review-world.ts";
import { groupPassed, inDispute } from "../src/conductor/group.ts";
import { changeRisk } from "../src/conductor/risk.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { GROUP } from "../src/review/group.ts";
import type { AngleId, Checker, GroupResult, ReviewResult } from "../src/review/result.ts";

const ship = safely();
const fail = answer("fix", ["major"]);
const block = answer("block");

let g: GroupWorld;
afterEach(() => g?.close());

/** Whether it passed at the pull request's newest commit, or at what `over` says. */
const passed = (over: { pr?: number; head?: string } = {}) =>
  g.w.inStore((store) => groupPassed(store, g.w.key, { pr: PR, head: g.w.github.head, ...over }));
const change = (work: (store: TicketStore) => void) => g.w.inStore(work);

/** A group that answered `first`, a small fix of it, and one check of that. */
async function fixedAfter(first: unknown[], ...then: unknown[]) {
  g = await groupWorld([...first, ...then]);
  const before = g.w.github.head;
  g.since.set(before, changed(5, "a.ts"));
  await g.fixed();
  if (g.w.ticket().state === "needs_user") await g.w.reviewAgain();
  await g.review();
  return before;
}

describe("whether the group passed", { timeout: 60_000 }, () => {
  it("is so for the commit all of them passed, and for no other", async () => {
    g = await groupWorld([ship, answer("ship", ["minor"], { safety: ship.safety }), ship]);
    expect(passed()).toBe(false);
    await g.review();
    expect(passed()).toBe(true);
    expect(passed({ pr: PR + 1 })).toBe(false);
    const old = g.w.github.head;
    const head = await g.w.push({ "more.md": "More.\n" });
    expect(passed({ head })).toBe(false);
    await g.w.reviews.poll(); // sees the new commit
    expect(passed({ head: old })).toBe(false);
  });

  it("isn't so for what one fresh agent passed", async () => {
    g = await groupWorld([ship], PLAIN);
    await g.review();
    expect(g.last()?.verdict).toBe("ship");
    expect(passed()).toBe(false);
  });

  it.each([
    ["found a problem", [ship, ship, fail]],
    ["couldn't prove a line", [ship, block, ship]],
    ["gave no answer, asked twice", [ship, ship, crashes, crashes]],
  ])("isn't so when one of them %s", async (_, answers) => {
    g = await groupWorld(answers);
    await g.review();
    expect(passed()).toBe(false);
  });

  it("isn't so once the user asked for another look", async () => {
    g = await groupWorld([ship, ship, ship]);
    await g.review();
    change((store) => store.forgetReviews(g.w.key.repo, g.w.key.number));
    expect(passed()).toBe(false);
  });

  it("is so after a small fix that one of them passed, while what all of them saw still counts", async () => {
    const before = await fixedAfter([ship, fail, ship], ship);
    expect(g.seen).toHaveLength(4);
    expect(passed()).toBe(true);
    change((store) => store.withdrawReview({ ...g.w.key, head: before }));
    expect(passed()).toBe(false);
  });

  it("isn't so once the check of the small fix itself no longer counts", async () => {
    await fixedAfter([ship, fail, ship], ship);
    change((store) => store.withdrawReview({ ...g.w.key, head: g.w.github.head }));
    expect(passed()).toBe(false);
  });

  it("isn't so after a small fix that has a problem", async () => {
    await fixedAfter([ship, fail, ship], fail);
    expect(passed()).toBe(false);
  });

  it("asks the whole group again after a small fix when one of them had given no answer or no proof", async () => {
    await fixedAfter([fail, crashes, crashes, ship], ship, ship, ship);
    expect(g.seen).toHaveLength(7);
    await g.close();
    await fixedAfter([block, ship, ship], ship, ship, ship);
    expect(g.seen).toHaveLength(6);
    expect(passed()).toBe(true);
  });

  it("gives a ticket labelled high risk the group, whatever its files are", async () => {
    g = await groupWorld([ship, ship, ship], PLAIN);
    const { repo, number } = g.w.key;
    const labels = { type: "docs", risk: "high", size: "S", complexity: "low" };
    const { title = "" } = g.w.ticket();
    const issue = { repo, number, title, ...labels, github: "open" as const };
    change((store) => store.upsert({ ...issue, filed_at: "2026-12-18T00:00:00Z" }, g.now()));
    await g.review();
    expect(g.seen).toHaveLength(3);
    expect(g.last()?.result?.group?.why).toBe("its ticket says it is high risk");
  });
});

describe("a review kept as passed that shouldn't be", { timeout: 60_000 }, () => {
  const EARLIER = "e".repeat(40);
  const checker = (angle: AngleId, said: Checker["said"] = "pass"): Checker => ({
    ...{ angle, said, why: "" },
  });
  /** Puts a `ship` of the group in the store as it is, whatever it says inside. */
  const kept = (
    head: string,
    base: string,
    group: Omit<GroupResult, "why">,
    verdict: "ship" | "fix" = "ship",
    w = g.w,
  ) =>
    w.inStore((store) => {
      const { repo, number } = w.key;
      const review = { ...seededReview(repo, number, head), pr: PR, base };
      const result: ReviewResult = {
        ...{ verdict, findings: [], criteria: [], summary: "Fine.", reviewedHead: head },
        ...{ adapter: "claude", model: "m", costUsd: 1, minutes: 1 },
        group: { why: "it is high risk", ticket: store.approvedBody(repo, number)?.hash, ...group },
      };
      store.startReview(review, 0);
      store.endReview(review, { result, comment: "", usd: 1, ended_at: review.started_at });
    });
  const all = GROUP.map((angle) => checker(angle));

  it("isn't a pass while one of the group says there is a problem, or what a small fix followed isn't what the ticket asks now", async () => {
    g = await groupWorld([]);
    const { head } = g.w.github;
    kept(head, "main", {
      checkers: all.map((one, i) => (i === 1 ? checker(one.angle, "fail") : one)),
    });
    expect(passed()).toBe(false);
    kept(head, "main", { checkers: [checker("fix")], after: EARLIER });
    const whole = (base: string, more = {}) => {
      kept(EARLIER, base, { checkers: all, ...more }, "fix");
      return passed();
    };
    expect(whole("main")).toBe(true);
    expect(whole("next")).toBe(false);
    expect(whole("main", { ticket: "0".repeat(64) })).toBe(false);
  });

  it("is a pass that settles a dispute, but a planted check's is none, of its own numbers or of the ticket's", async () => {
    const p = await plantedWorld([onPlant("ship")]);
    try {
      await p.plant();
      const { pr, ticket } = p.seen[1] ?? {};
      const { number, head = "" } = pr ?? {};
      expect([number, ticket?.number]).toEqual([expect.any(Number), expect.any(Number)]);
      const counts = (key: number, of: { pr: number; head: string }) =>
        p.w.inStore((store) => groupPassed(store, { ...p.w.key, number: key }, of));
      for (const key of [ticket?.number ?? 0, p.w.key.number])
        for (const one of [number ?? 0, PR]) expect(counts(key, { pr: one, head })).toBe(false);
      const { repo, number: own } = p.w.key;
      const open = () =>
        p.w.inStore((store) => inDispute(store, p.w.key, store.latestReview(repo, own) ?? null));
      p.w.inStore((store) => {
        const { head: judged = "", result: review } = store.latestReview(repo, own) ?? {};
        if (!review) throw new Error("the ticket wasn't checked");
        const at = "2020-01-01T00:00:00.000Z";
        store.keepDispute(p.w.key, { attempt: 1, head: judged, at, review, words: "No." });
      });
      expect(open()).toContain("in dispute");
      kept(p.w.github.head, "main", { checkers: all }, "ship", p.w);
      expect(open()).toBeNull();
      expect(counts(p.w.key.number, { pr: PR, head: p.w.github.head })).toBe(true);
    } finally {
      await p.close();
    }
  });
});

describe("the code that says it", () => {
  it.each([
    "engine/src/conductor/group.ts",
    "engine/src/conductor/dispute.ts",
    "engine/src/review/group.ts",
  ])("is protected, and high risk to change: %s", async (filename) => {
    await readFile(join(import.meta.dirname, "../..", filename));
    expect(protectedChanges(`M\0${filename}\0`)).toHaveLength(1);
    const files = [{ filename, status: "modified", changes: 1, patch: "+a" }];
    expect((await changeRisk("low", files)).level).toBe("high");
  });
});
