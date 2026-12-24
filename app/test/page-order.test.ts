// When the list may move under the user's eyes: not while they are at the window, by whatever sign of
// them, but at once by what they did. And that the buttons for what is recommended do it.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Board, Press } from "../../engine/src/api.ts";
import { closeCore, coreWindow, wait } from "../../test-support/core-window.ts";
import { waits } from "../../test-support/page-lists.ts";

afterEach(closeCore);

const MINUTE = 60_000;
const drawn = vi.hoisted(() => () => import("../../test-support/drawn.ts"));
vi.mock("../src/window/h.ts", async () => (await drawn()).nothingDrawn);
vi.mock("../src/looks/index.ts", async () => (await drawn()).drawn);

/** A window on 1, 2 and 3 that nobody has touched for a while; then the engine lists them backwards. */
async function turned() {
  const w = await coreWindow(1, 2, 3);
  const { engine } = w;
  await wait(2 * MINUTE);
  const board = engine.board.bind(engine);
  const backwards = () =>
    Object.assign(engine, {
      board: async () => {
        const now = (await board()) as unknown as Board;
        return { ...now, waiting: [...now.waiting].reverse() };
      },
    });
  const listed = () => w.view().groups[0]?.cards.map((card) => card.number);
  return { ...w, backwards, listed };
}

describe("the list", () => {
  it.each(["pointermove", "wheel", "keydown"] as const)(
    "holds still for a minute after a %s",
    async (how) => {
      const w = await turned();
      w.uses(how);
      w.backwards();
      await wait(MINUTE / 2);
      expect(w.listed()).toEqual(["#1", "#2", "#3"]);
      await wait(MINUTE);
      expect(w.listed()).toEqual(["#3", "#2", "#1"]);
    },
  );

  it("is in the engine's order at once when they did something to a ticket", async () => {
    const w = await turned();
    w.uses("pointermove");
    w.backwards();
    await w.select(2);
    await w.does("approve");
    expect(w.listed()).toEqual(["#3", "#1"]);
  });
});

describe("the button for what is recommended", () => {
  async function waitingFor(press: Press) {
    const w = await coreWindow(1);
    const now = (await w.engine.board()) as unknown as Board;
    const tickets = now.tickets.map((one) => ({ ...one, state: "in_review", pr: 101 }));
    const waiting = now.tickets.map((one) => waits(one, { for: "resume", press }));
    const resumed = vi.fn(async () => {});
    Object.assign(w.engine, {
      board: async () => ({ ...now, tickets, waiting }),
      resumeReviews: resumed,
    });
    await wait(5_000);
    return { ...w, resumed };
  }

  it("resumes the reviews", async () => {
    const w = await waitingFor("resume");
    expect(w.resumed).not.toHaveBeenCalled();
    await w.does("resume");
    expect(w.resumed).toHaveBeenCalledOnce();
  });

  it("opens the settings, where the daily limit is", async () => {
    const w = await waitingFor("settings");
    await w.does("settings");
    expect(w.view().panel).toBe("settings");
  });
});
