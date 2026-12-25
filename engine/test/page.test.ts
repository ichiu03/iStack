// What the page says waits for the user (api.ts, Board): the catch-up's own list, order and picks, read
// without waiting for GitHub.
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, PR, TICKET } from "../../test-support/review-world.ts";
import { type Board, type BoardWaiting, type CatchUpWaiting, ROUTES } from "../src/api.ts";
import { pressFor } from "../src/conductor/catch-up-picks.ts";
import type { TicketStore } from "../src/conductor/store.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
afterEach(() => m?.close());

async function reviewed(on: "on" | "off" = "off") {
  m = await mergeWorld([answer("ship", ["minor"])]);
  await m.w.review();
  await m.set(on);
}

const page = async () => (await m.ask("GET", ROUTES.conductorBoard)).body as Board;
/** The page once GitHub has answered what it was asked. */
const settled = async () => {
  await page();
  await expect
    .poll(async () => JSON.stringify((await page()).waiting))
    .not.toContain("is checking");
  return page();
};
const plain = (all: BoardWaiting[]): CatchUpWaiting[] => all.map(({ press: _, ...one }) => one);
/** How often GitHub was asked about the PR's place in the merge queue: once a look. */
const looks = () =>
  m.github.calls.filter((args) => args.some((arg) => arg.includes("mergeStateStatus"))).length;

/** Tickets in every state that waits, each with its own reason. */
function crowd(store: TicketStore) {
  const at = new Date("2026-12-20T08:00:00Z");
  for (const n of [40, 41, 42, 43, 44]) seedInReview(store, FAKE_REPO, m.w.dir, n, `Ticket ${n}`);
  for (const n of [40, 41, 44]) store.setState(FAKE_REPO, n, "awaiting_approval", at);
  for (const n of [42, 43]) store.setState(FAKE_REPO, n, "needs_user", at);
}

describe("what waits for the user on the page", FLOW, () => {
  it("is the catch-up's list, in its order, with its picks", async () => {
    await reviewed();
    m.w.inStore(crowd);
    const { waiting } = await settled();
    const report = await m.catchUp();
    expect(report.waiting.length).toBeGreaterThan(5);
    expect(plain(waiting)).toEqual(report.waiting);
    expect(waiting[0]).toMatchObject({ number: TICKET, recommended: { pick: "Merge it." } });
    expect(plain((await page()).waiting)).toEqual(report.waiting);
  });

  it("leaves out what iStack merges by itself, as the catch-up does", async () => {
    await reviewed("on");
    const { waiting, ready } = await settled();
    const report = await m.catchUp();
    expect(waiting).toEqual([]);
    expect(ready).toEqual(report.ready);
    expect(ready).toMatchObject([{ number: TICKET, pr: PR }]);
  });

  it("follows what a report found on GitHub", async () => {
    await reviewed();
    await settled();
    m.github.view.isDraft = true;
    const { waiting } = await m.catchUp();
    expect(waiting[0]?.recommended.pick).toBe("Don't merge it yet.");
    expect(plain((await page()).waiting)).toEqual(waiting);
  });
});

describe("GitHub, for the page", FLOW, () => {
  it("is never waited for, and the page says it is being asked", async () => {
    await reviewed();
    let answered = () => {};
    const slow = new Promise<void>((done) => {
      answered = done;
    });
    m.github.before = () => slow;
    const [first] = (await page()).waiting;
    expect(first?.recommended).toEqual({
      pick: null,
      why: "iStack is checking on GitHub whether it still passes.",
    });
    answered();
    expect((await settled()).waiting[0]?.recommended.pick).toBe("Merge it.");
  });

  it("is asked once for many reads of the page, and again after ten minutes", async () => {
    await reviewed();
    await settled();
    const before = looks();
    for (let i = 0; i < 5; i++) await page();
    m.pass(9 * MINUTE);
    await page();
    await page();
    expect(looks()).toBe(before);
    m.pass(2 * MINUTE);
    await page();
    await expect.poll(looks).toBe(before + 1);
  });

  it("that can't be read says so, and is asked again a minute later", async () => {
    await reviewed();
    m.offline();
    const { waiting } = await settled();
    expect(waiting[0]?.recommended.why).toMatch(/^GitHub couldn't be read/);
    m.online();
    await page();
    expect((await page()).waiting[0]?.recommended.pick).toBeNull();
    m.pass(2 * MINUTE);
    await expect.poll(async () => (await page()).waiting[0]?.recommended.pick).toBe("Merge it.");
  });
});

describe("what to press for a pick", () => {
  const press = (pick: string | null, wants: CatchUpWaiting["for"] = "stopped") =>
    pressFor({ for: wants, recommended: { pick, why: "" } } as CatchUpWaiting);

  it.each([
    ["Send it back, to say what done means.", "change"],
    ["Send it back, and ask for a smaller piece.", "change"],
    ["Answer it on the ticket, then try again.", "change"],
    ["Change what its ticket asks for, then try again.", "change"],
    ["Take its size label off on GitHub, then try again.", null],
    ["Correct what its issue says it waits for, then try again.", "change"],
    ["Don't merge it yet.", "none"],
    ["Ask for another review.", "review_again"],
    ["Look at what isn't proven first.", "open_pr"],
    ["Check the pull request for a password or a key first.", "open_pr"],
    ["Try it, then merge it.", "try"],
    ["Leave it.", "none"],
    ["Say yes.", null],
    ["Try again.", null],
    ["Merge it.", null],
    [null, null],
  ])("%s", (pick, asked) => {
    expect(press(pick)).toBe(asked);
  });

  it("is to resume the reviews, whatever comes before that", () => {
    expect(press("Sign in to Claude Code, then resume them.", "resume")).toBe("resume");
  });
});
