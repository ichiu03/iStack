// A ticket whose last run left what looks like a password in its pull request: that run failed, so the
// ticket itself has no pull request, and what waits for the user names it.
import { expect, it, onTestFinished, vi } from "vitest";
import type { Board, BoardTicket } from "../../engine/src/api.ts";
import { closeCore, coreWindow, REPO, wait } from "../../test-support/core-window.ts";
import { waits } from "../../test-support/page-lists.ts";
import { pullLinks } from "../src/evidence-links.ts";

const drawn = vi.hoisted(() => () => import("../../test-support/drawn.ts"));
vi.mock("../src/window/h.ts", () => drawn().then((one) => one.nothingDrawn));
vi.mock("../src/looks/index.ts", () => drawn().then((one) => one.drawn));

const LINK = `https://github.com/${REPO}/pull/107`;

it("opens that pull request, which the app lets it open", async () => {
  onTestFinished(closeCore);
  const w = await coreWindow(1);
  const board = await w.engine.board();
  const [ticket] = board.tickets as unknown as BoardTicket[];
  const waiting = [waits(ticket as BoardTicket, { pr: 107, press: "open_pr" })];
  w.engine.board = async () => ({ ...board, waiting });
  await wait(2_000);
  const [first, ...rest] = w.view().ticket?.actions ?? [];
  expect(first).toMatchObject({ action: "openPr", main: true });
  expect(rest.map(({ action, main }) => [action, main])).toEqual([
    ["approve", false],
    ["sendBack", false],
  ]);
  const open = vi.fn();
  vi.stubGlobal("window", { open });
  await w.does("openPr");
  expect(open.mock.calls).toEqual([[LINK]]);
  expect(pullLinks({ ...board, waiting } as unknown as Board)).toEqual([LINK]);
});
