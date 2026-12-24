// What the catch-up report says while something iStack merged has broken main: it opens with it, counts it
// as waiting only when the user has to act, and doesn't call that merge merged. Over real git and a pretend
// GitHub (test-support/undo-world.ts).
import { afterEach, describe, expect, it } from "vitest";
import { NEEDS_LABEL } from "../../test-support/merge-world.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { ROUTES } from "../src/api.ts";

let u: UndoWorld;
afterEach(() => u.close());

const says = async () => (await u.board()).main?.says ?? "main is fine";
const merged = async () => (await u.m.catchUp()).merged.map((one) => one.number);

describe("the report while main is broken", { timeout: 60_000 }, () => {
  it("opens with the undo that waits for the label, first of what waits, and calls nothing merged", async () => {
    u = await undoWorld();
    await u.merge107();
    expect(await merged()).toEqual([7]);
    u.github.guard = NEEDS_LABEL;
    await u.look(5);
    expect(await says()).toContain("add the tests-approved label to pull request #201");

    const report = await u.m.catchUp();
    expect(report.summary).toContain(`${await says()} 1 waits for you (1 about main); `);
    expect(report.summary).not.toContain("merged by iStack");
    expect([report.empty, report.merged, report.shipped]).toEqual([false, [], []]);
    expect(report.waiting).toEqual([
      expect.objectContaining({
        ...{ for: "main", number: 7, pr: 201, what: await says(), risk: "low" },
        pr_link: "https://github.com/owner/repo/pull/201",
        recommended: { pick: "Do this first.", why: expect.stringContaining("fails its checks") },
      }),
    ]);
    // The page has it too, and its button opens the undo.
    expect((await u.board()).waiting).toEqual([{ ...report.waiting[0], press: "open_pr" }]);

    // Still news after the user has seen it; over once it is.
    await u.m.see(report);
    expect((await u.m.catchUp()).empty).toBe(false);
    u.github.guard = null;
    u.mergeUndo();
    await u.settle();
    const after = await u.m.catchUp();
    expect(after.summary).not.toContain("broke main");
    expect(after.waiting.filter((one) => one.for === "main")).toEqual([]);
  });

  it("says it, with nothing for the user, while iStack is on it", async () => {
    u = await undoWorld();
    await u.withUndo();
    const report = await u.m.catchUp();
    expect(report.summary).toContain(`${await says()} Nothing waits for you; `);
    expect([report.waiting, report.merged]).toEqual([[], []]);
  });

  it("has it wait for the user while merging by itself is off", async () => {
    u = await undoWorld();
    await u.m.set("off");
    u.merged(9, { "nine.txt": "9" });
    await u.settle();
    expect((await u.m.catchUp()).waiting).toEqual([
      expect.objectContaining({ for: "main", number: 9, pr: 109, what: await says() }),
    ]);
    expect(await says()).toContain("so turn that on");
    expect((await u.board()).waiting).toMatchObject([{ for: "main", press: "settings" }]);
  });

  it("offers a new one once main breaks after the last, though no ticket moved", async () => {
    u = await undoWorld();
    u.merged(9, { "nine.txt": "9" });
    await u.m.catchUp();
    await u.look(1);
    expect((await u.m.ask("GET", ROUTES.catchUp)).body).toMatchObject({ behind: true });
  });
});
