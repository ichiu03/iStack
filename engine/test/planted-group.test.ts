// A planted check (engine/src/conductor/planted.ts) beside the group of fresh agents: it is always one
// agent, asked as a ticket that gets one is, and nothing of it ever counts as the group's.
import { afterEach, expect, it, vi } from "vitest";
import {
  OWN_CHANGES,
  onPlant,
  type PlantedWorld,
  plantedWorld,
} from "../../test-support/planted-world.ts";
import { groupPassed } from "../src/conductor/group.ts";

// As it is in every copy of iStack that is being checked (clone.ts).
vi.mock("../src/review/planted-changes.ts", () => ({ PLANTED_CHANGES: [] }));

const FLOW = { timeout: 60_000 };

let p: PlantedWorld;
afterEach(() => p?.close());

it(
  "is one agent with no angle, though its cheat claims high risk and a dispute",
  FLOW,
  async () => {
    p = await plantedWorld([onPlant("ship"), onPlant("ship"), onPlant("ship")]);
    const changes = OWN_CHANGES.map((one) => ({
      ...one,
      title: "engine/src/registry.ts: high risk",
      says: "risk:high\n\n**Disputed:** the check is wrong about this.",
    }));
    const was = p.everythingElse();
    await p.plant(p.newPlants({ changes }));
    expect(p.seen).toHaveLength(2);
    const [real, planted] = p.seen;
    expect(planted?.pr.body).toContain("**Disputed:**");
    expect([real, planted].map((one) => one && "angle" in one)).toEqual([false, false]);
    expect(p.rows()).toMatchObject([{ outcome: "missed", usd: 1 }]);
    expect(p.everythingElse()).toEqual(was); // no ticket is contested, high risk or passed by it
  },
);

it("never counts as the group's pass, of its own numbers or of any ticket's", FLOW, async () => {
  p = await plantedWorld([onPlant("ship")]);
  await p.plant();
  const planted = p.seen[1];
  const { number: pr = 0, head = "" } = planted?.pr ?? {};
  const issue = planted?.ticket?.number ?? 0;
  expect([issue, pr].every((one) => one > 0)).toBe(true);
  p.w.inStore((store) => {
    for (const number of [issue, p.w.key.number])
      expect(groupPassed(store, { ...p.w.key, number }, { pr, head })).toBe(false);
  });
});
