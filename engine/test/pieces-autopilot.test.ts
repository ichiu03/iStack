// Autopilot (engine/src/conductor/autopilot-watch.ts) on a ticket that waits for its small pull requests: it
// stays on while they get further, and no longer than for any other work that hangs.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import {
  closeWorlds,
  type PieceWorld,
  part,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";
import { AutopilotWatch, MOST_HANGING_MS } from "../src/conductor/autopilot-watch.ts";
import { progress, standing } from "../src/conductor/autopilot-work.ts";
import type { TicketStore } from "../src/conductor/store.ts";

const MINUTE = 60_000;
const { repo, number } = KEY;

afterEach(closeWorlds);

describe("autopilot on a ticket whose small pull requests are out", { timeout: 60_000 }, () => {
  /** Turned on for the ticket after a run with two pieces; `hangs` looks for so long with GitHub away. */
  async function covered() {
    const w = await ranWorld([`${part(1)}${part(2)}${WHOLE}`]);
    const on = { id: "a", repo, on_at: w.clock.now.toISOString(), bed: false, words: null };
    w.read((store) => store.startAutopilot(on, [number]));
    const night = new AutopilotWatch({ runner: w.engine.runner, repo });
    const hangs = async (ms: number) => {
      w.github.before = () => {
        throw new Error("connection reset");
      };
      await w.look();
      for (let left = ms; left > 0; left -= MINUTE) {
        w.pass(MINUTE);
        await night.poll();
      }
      w.github.before = () => {};
    };
    const look = () => night.poll();
    return { w, hangs, look, isOn: () => w.read((store) => store.autopilot(repo)) !== undefined };
  }

  it("is over once one has hung for hours, so that nothing keeps the Mac awake for it", async () => {
    const { hangs, isOn } = await covered();
    await hangs(MOST_HANGING_MS - 5 * MINUTE);
    expect(isOn()).toBe(true);
    await hangs(10 * MINUTE);
    expect(isOn()).toBe(false);
  });

  it("goes on as each gets further, however long all of them take", async () => {
    const { w, hangs, isOn } = await covered();
    await hangs(MOST_HANGING_MS - 5 * MINUTE);
    await w.look(3);
    expect(w.pieces()).toEqual(["1 landed", "2 open"]);
    await hangs(MOST_HANGING_MS - 5 * MINUTE);
    expect(isOn()).toBe(true);
    await w.settle();
    expect(w.state()).toBe("in_review");
  });

  it("is over once someone else's hand in it makes it the user's", async () => {
    const { w, look, isOn } = await covered();
    await w.look();
    await look();
    expect(isOn()).toBe(true);
    w.github.change(201, { state: "CLOSED" });
    await w.look();
    await look();
    expect([w.state(), isOn()]).toEqual(["needs_user", false]);
  });

  /** Where the ticket stands with so many dollars a day, when a check costs $5. */
  const stands = (w: PieceWorld, daily_cap_usd: number | null) =>
    w.read((store) => {
      const seven = store.routedTicket(repo, number);
      if (!seven) throw new Error("no ticket");
      return standing(store, seven, {
        ...{ limits: { daily_cap_usd, hard_multiplier: 1 } as never, cloud: undefined },
        ...{ main: null, now: w.clock.now, reviews: true, merges: true, undoes: true },
        ...{ reviewUsd: () => ({ most: 50, least: 50 }), pieceUsd: () => 5 },
      });
    });
  const reviewOf = (w: PieceWorld) =>
    w.read((store: TicketStore) => {
      const seven = store.routedTicket(repo, number);
      return seven && progress(store, seven, 1).review;
    });

  it("lets the Mac sleep when the day has no money left for the check", async () => {
    const { w } = await covered();
    await w.look();
    expect(w.pieces()[0]).toBe("1 open");
    w.read((store) => store.setAttemptUsd({ ...KEY, attempt: 1 }, 20));
    expect(stands(w, null)).toBe("outside");
    expect(stands(w, 25)).toBe("outside");
    expect(stands(w, 20)).toBe("tomorrow");
    expect(stands(w, 4)).toBe("theirs");
  });

  it("doesn't count the time one waits for the checks' slot", async () => {
    const { w } = await covered();
    await w.look();
    const isQueued = () =>
      w.read((store) => {
        const seven = store.routedTicket(repo, number);
        return seven && progress(store, seven, 1).queued;
      });
    expect(isQueued()).toBe(false);
    w.another(8);
    sqlOn(
      w.file("conductor.db"),
      "UPDATE pieces SET state = 'checking' WHERE number = 8 AND n = 1",
    );
    expect(isQueued()).toBe(true);
  });

  it("works while one is checked, and counts how long that takes", async () => {
    const { w } = await covered();
    const during: unknown[] = [];
    w.answers["Title 1"] = async () => {
      during.push(stands(w, 20), reviewOf(w));
      return "ship";
    };
    await w.look(2);
    expect(during).toEqual(["works", w.rows()[0]?.started_at]);
  });
});
