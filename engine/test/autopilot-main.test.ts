// Autopilot and the default branch (undo.ts): a merge of the night is watched to its end, an undo iStack
// makes by itself doesn't end the night, and what is said of a broken `main` is true for the settings.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { switchOf } from "../../test-support/autopilot-world.ts";
import { changed, groupWorld, RISKY } from "../../test-support/group-world.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { MOST_HANGING_MS } from "../src/conductor/autopilot-watch.ts";

describe("a night in which main breaks", { timeout: 90_000 }, () => {
  let u: UndoWorld;
  afterEach(() => u.close());

  const inBed = async (setting: "on" | "off") => {
    u = await undoWorld();
    await u.m.set(setting);
    const pilot = switchOf(u.m);
    const isOn = async () => {
      await u.m.night.poll();
      return pilot.isOn();
    };
    return { isOn, goToBed: () => pilot.turnOn({ bed: true }) };
  };
  /** #7's merge, by autopilot, whose checks came to that so far. */
  const merge = () => u.merge107("running");
  const failNow = () => u.github.main.set(u.github.merged.get(107) ?? "", "failure");

  it("isn't over before it is known what the last merge did, nor before that is undone", async () => {
    const { isOn, goToBed } = await inBed("on");
    await goToBed();
    await merge();
    const { pid } = await u.m.caffeinate.running();
    // Its issue is closed by the merge, which ends its cover.
    const db = new DatabaseSync(u.w.file("conductor.db"));
    db.exec(`UPDATE tickets SET github = 'closed' WHERE number = ${TICKET}`);
    db.close();
    expect(u.w.inStore((store) => store.isCovered(u.w.key))).toBe(false);
    expect(await isOn()).toBe(true);
    failNow();
    await u.look(1);
    expect(u.row()?.state).toBe("broke");
    expect(await isOn()).toBe(true);
    await u.settle();
    expect(u.row()?.state).toBe("returned");
    expect(await isOn()).toBe(false);
    await u.m.caffeinate.gone(pid);
  });

  it.each(["passes", "fails, which only the user undoes"])("is over once main %s", async (then) => {
    const { isOn, goToBed } = await inBed("off");
    await goToBed();
    await merge();
    expect(await isOn()).toBe(true);
    if (then === "passes") u.github.main.set(u.github.merged.get(107) ?? "", "success");
    else failNow();
    await u.look(2);
    expect(await isOn()).toBe(false);
  });

  it("is over once the undo is in and its ticket waits for merging by itself to be on", async () => {
    const { isOn, goToBed } = await inBed("off");
    await goToBed();
    await merge();
    u.w.inStore((store) => {
      const row = store.mainWatch(u.w.key.repo, 107);
      if (row) store.putWatch({ ...row, state: "undone" });
    });
    expect(await isOn()).toBe(false);
  });

  it("isn't over while GitHub still holds an undo iStack merges by itself", async () => {
    const { isOn, goToBed } = await inBed("on");
    await u.w.review();
    await goToBed();
    u.merged(9, { "nine.md": "x\n" });
    u.github.guard = { state: "expected", description: "" };
    await u.look(5);
    expect(u.row(109)).toMatchObject({
      state: "broke",
      why: expect.stringContaining("see on GitHub"),
    });
    expect(await isOn()).toBe(true);
    u.github.guard = null;
    await u.look(4);
    expect(u.row(109)?.state).toBe("returned");
    expect(await isOn()).toBe(true);
  });

  it("promises no undo beside a waiting ticket while merging by itself is off", async () => {
    const { goToBed } = await inBed("off");
    await u.w.review();
    await goToBed();
    u.merged(9, { "nine.md": "x\n" });
    await u.look(3);
    const said = JSON.stringify([await u.board(), await u.m.catchUp()]);
    expect(said).toContain("Merging by itself is off, so turn that on and iStack undoes it.");
    expect(said).not.toContain("iStack is preparing its undo");
  });
});

describe("the check of a small fix", { timeout: 90_000 }, () => {
  it("keeps the Mac awake while today's money has room for that alone, for hours at most", async () => {
    const g = await groupWorld([safely(), answer("fix", ["major"]), safely(), safely()], RISKY);
    try {
      const pilot = switchOf(g);
      g.since.set(g.w.github.head, changed(5, "a.ts"));
      await g.w.review();
      const head = await g.w.push({ "fixed.md": "Fixed.\n" });
      g.w.inStore((store) => {
        store.keepOwnCommit(g.w.key, head, null);
        store.setAttemptUsd({ ...g.w.key, attempt: 1 }, 180);
      });
      g.w.github.ci = "pending";
      await g.w.reviews.poll();
      expect((await pilot.turnOn({ bed: true })).status).toBe(200);
      await g.night.poll();
      expect((await pilot.view()).on?.mac).toContain("stays awake until the work ends");
      for (let ms = 0; ms <= MOST_HANGING_MS; ms += MINUTE) {
        g.pass(MINUTE);
        await g.night.poll();
      }
      expect(await pilot.isOn()).toBe(true); // the whole group's money may come tomorrow
    } finally {
      await g.close();
    }
  });
});
