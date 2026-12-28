// The outside reviewer's seat costs nothing, so the daily limit leaves it alone: what it says adds nothing to
// the day, a pull request goes on waiting for it while the day is over, and only the work that its words ask
// for, a fix or a check, waits for room.
import { writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { type OutsiderWorld, outsiderWorld } from "../../test-support/outsider-world.ts";
import { answer, fixClaude, PR_BODY } from "../../test-support/review-world.ts";
import { dayStart } from "../src/conductor/day-spend.ts";
import type { ReviewInput } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const DAY = 24 * 60;
const ship = answer("ship");

let m: OutsiderWorld;
afterEach(() => m?.close());

/** Other work of now costs `usd`. */
const others = (usd: number) =>
  m.w.inStore((store) => {
    const at = m.now().toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), usd, at);
  });
const spentOn = (at: Date) => m.w.inStore((store) => store.spentSince(dayStart(at)));
const asksForChange = async () => {
  m.outsider.review("CHANGES_REQUESTED", { body: "Name it better." });
  await m.look();
  expect(m.last()).toMatchObject({ verdict: "fix", result: { adapter: "outside" } });
};
/** iStack's own check has passed the pull request, which waits for the outside reviewer. */
async function passed(answers: unknown[] = [ship], options = {}) {
  m = await outsiderWorld(answers, options);
  await m.look();
  expect([m.last()?.verdict, m.state()]).toEqual(["ship", "in_review"]);
}
const waits = () => {
  expect([m.last()?.verdict, m.state(), m.seen.length]).toEqual(["ship", "in_review", 1]);
  expect(m.notes()).toContain("it waits for coderabbitai[bot]'s own review");
};

describe("what the outside reviewer says", FLOW, () => {
  it("costs nothing, on the day of the check it takes the place of or on a later one", async () => {
    await passed();
    const checked = m.now();
    const before = spentOn(checked);
    expect(before).toBeGreaterThan(0);
    m.pass(DAY * 60_000);
    await asksForChange();
    expect(spentOn(m.now())).toBe(0);
    expect(spentOn(checked)).toBe(before); // the check it took the place of still counts, once
  });
});

describe("while the day's limit is reached", FLOW, () => {
  it("the wait for it goes on, and what it asks to change is made once the day has room", async () => {
    await passed([ship], { realFixes: true });
    others(200);
    await m.look(11);
    await m.look();
    waits();
    expect(m.asks()).toEqual(["body=@coderabbitai review"]);
    expect((await m.shown())?.run?.review_wait ?? null).toBeNull();
    await asksForChange();
    expect(m.state()).toBe("approved");
    expect(await m.run()).toBe(409);
    expect(m.w.ticket().attempts).toHaveLength(1);
    await fixClaude(m.w, PR_BODY);
    m.pass(DAY * 60_000);
    expect(await m.run()).toBe(200);
    expect(m.w.ticket().attempts).toHaveLength(2);
  });

  it("a check that reached it as it passed isn't done again, and its pull request waits all the same", async () => {
    const signals: AbortSignal[] = [];
    m = await outsiderWorld([
      ({ signal }: ReviewInput) => {
        signals.push(signal);
        others(200);
        return ship;
      },
    ]);
    // The outside reviewer is looked up only once the limit has stopped all that is left of the check.
    m.github.before = async (args) => {
      const [signal] = signals;
      if (args[1] !== "graphql" || !signal || signal.aborted) return;
      await new Promise((stopped) => signal.addEventListener("abort", stopped, { once: true }));
    };
    await m.look();
    expect(signals.map(({ aborted }) => aborted)).toEqual([true]);
    waits();
    m.pass(DAY * 60_000);
    await m.look();
    waits();
  });

  it("a dispute of what it asked for gets no group once there is room, but the one check", async () => {
    await passed([ship, ship], { realFixes: true });
    await asksForChange();
    await fixClaude(m.w, "", false, { made: "nothing", disputed: "The name is right." });
    await m.run();
    await m.look();
    others(200);
    expect((await m.settle("without")).status).toBe(200);
    await m.look();
    await m.look();
    expect(m.seen).toHaveLength(1);
    expect((await m.shown())?.run?.review_wait).toContain("the daily limit of $200 is reached");
    await writeFile(m.w.file("settings"), "daily_limit=off\n");
    await m.look();
    expect(m.seen).toHaveLength(2);
    expect(m.last()).toMatchObject({ verdict: "ship" });
    expect(m.last()?.result?.group).toBeUndefined();
  });
});
