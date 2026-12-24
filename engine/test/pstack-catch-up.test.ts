// The catch-up report on a newer pstack that iStack took by itself: runs work by it, and nobody was asked.
import { afterEach, expect, it } from "vitest";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import type { CatchUp } from "../src/api.ts";

let m: MergeWorld;
afterEach(() => m.close());

/** One that was looked at a second after `report`, and taken; `why` for one the user said yes to. */
function taken({ made_at }: CatchUp, why: string[] = []): void {
  const at = new Date(Date.parse(made_at) + 1_000).toISOString();
  const update = {
    ...{ tree: "a".repeat(40), commit_id: "b".repeat(40), version: "0.15.60", manifest: "m" },
    ...{ shipped: "c", owner_pid: 1, owner_started: "then", started_at: at },
  };
  m.w.inStore((store) => {
    const id = store.startUpdate(update, 0);
    const said = { changed: "It adds a step", why, usd: 0, ended_at: at };
    store.endUpdate(id, { outcome: why.length ? "waiting" : "taken", ...said });
    if (why.length) store.answerUpdate(id, "taken");
  });
  m.pass(MINUTE);
}

it("says which one it is and what is new, once, though nothing else happened", async () => {
  m = await mergeWorld([]);
  const before = await m.catchUp();
  await m.see(before);
  m.pass(MINUTE);
  expect(await m.catchUp()).toMatchObject({ empty: true });
  taken(before);
  const report = await m.catchUp();
  expect(report).toMatchObject({
    empty: false,
    pstack: { id: 1, version: "0.15.60", changed: "It adds a step" },
  });
  expect(report.summary).toContain("pstack updated");
  await m.see(report);
  m.pass(MINUTE);
  expect(await m.catchUp()).not.toHaveProperty("pstack");
}, 60_000);

it("says nothing of one the user took themselves", async () => {
  m = await mergeWorld([]);
  const before = await m.catchUp();
  await m.see(before);
  taken(before, ["It is odd"]);
  const report = await m.catchUp();
  expect(report.empty).toBe(true);
  expect(report).not.toHaveProperty("pstack");
}, 60_000);
