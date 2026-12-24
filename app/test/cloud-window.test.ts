// What the window says of a run in the cloud: where it is, what it counts for, and why one isn't there.
import { expect, it } from "vitest";
import type { BoardRun, BoardTicket, CloudRunView, LastTry } from "../../engine/src/api.ts";
import { settingsView } from "../src/window/core-panels.ts";
import { placeOf, placeSaid, stand } from "../src/window/core-stand.ts";
import { firstState } from "../src/window/core-state.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
/** A run that started 40 minutes ago and hasn't said a word for 30. */
const run = (cloud?: CloudRunView) =>
  ({
    attempt: { started_at: "2026-12-22T11:20:00Z", usd: 15, model: "m" },
    log_tail: ["2026-12-22T11:30:00.000Z Reading the ticket"],
    last_word: "2026-12-22T11:30:00Z",
    ...(cloud && { cloud }),
  }) as unknown as BoardRun;
const at = (more: Partial<BoardTicket>) =>
  ({ repo: "octo/demo", number: 9, state: "running", ...more }) as BoardTicket;
const said = (ticket: BoardTicket) => stand(ticket, firstState(), NOW);

it.each([
  ["waiting", "Waiting for GitHub"],
  ["running", "Running on GitHub"],
  ["finished", "Finished, handing in its work"],
] as const)("says where a run in the cloud is: %s", (state, words) => {
  const ticket = at({ run: run({ state, about_usd: null }) });
  expect(said(ticket)).toMatchObject({ line: words, latest: words });
  expect(said(ticket).spent).toBe("40 min, counts as $15.00, its whole budget");
  expect([placeOf(ticket), placeSaid(ticket)]).toEqual([
    "Cloud",
    "In the cloud, on GitHub's machines",
  ]);
});

it("says that a run is on the Mac, with its last words and its silence as before", () => {
  const ticket = at({ run: run() });
  expect([placeOf(ticket), placeSaid(ticket)]).toEqual(["Mac", "On this Mac"]);
  expect(said(ticket).line).toBe("No word from it for 30 minutes");
  expect(said(ticket).spent).toBe("40 min, $15.00 so far");
});

it("says nothing of a place while the ticket has no run, but why its next won't be in the cloud", () => {
  const none = at({ state: "approved", run: null });
  expect([placeOf(none), placeSaid(none)]).toEqual([undefined, null]);
  const refused = { ...none, not_cloud: "GitHub started no run: it has no such workflow" };
  expect(placeSaid(refused)).toBe(
    "On this Mac, because GitHub started no run: it has no such workflow.",
  );
});

it.each([
  [
    { usd: 15, cloud: { state: "finished", about_usd: 0.75 } },
    "It counts as $15.00, its whole budget (by its own word, about $0.75).",
  ],
  [
    { usd: 15, cloud: { state: "finished", about_usd: null } },
    "It counts as $15.00, its whole budget.",
  ],
  [{ usd: 0, cloud: { state: "waiting", about_usd: null } }, "It cost $0.00."],
] as const)("says what a run in the cloud came to: %o", (more, words) => {
  const last_try = {
    outcome: "failed",
    failures: 1,
    why: "It failed.",
    log: "",
    ...more,
  } as LastTry;
  const ticket = at({ state: "awaiting_approval", run: null, last_try });
  expect(said(ticket).because).toBe(`Failed once. It failed. ${words}`);
});

it("has a switch for it once the engine has said how it is set", () => {
  const switchFor = (cloud: "on" | "off" | null) =>
    settingsView({ ...firstState(), cloud: cloud && { cloud, at_once: 3 } }, NOW).toggles.find(
      ({ id }) => id === "cloud",
    );
  expect(switchFor(null)).toBeUndefined();
  expect(switchFor("off")).toMatchObject({ on: false, hint: "Every ticket runs on this Mac" });
  expect(switchFor("on")?.on).toBe(true);
  expect(switchFor("on")?.hint).toContain("Up to 3 tickets at once");
});
