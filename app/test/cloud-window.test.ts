// What the window says of a run in the cloud: where it is, what it counts for, and why one isn't there.
import { expect, it } from "vitest";
import type { BoardRun, BoardTicket, CloudRunView, LastTry } from "../../engine/src/api.ts";
import { runsLinks } from "../src/evidence-links.ts";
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
  expect(said(ticket).line).toBe(
    "No word from it for 30 minutes. At 40 iStack saves its work and starts it again from there",
  );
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

it("says what a run in the cloud came to, and that one GitHub was never asked for cost nothing", () => {
  const words = (usd: number, about_usd: number | null) => {
    const cloud = { state: "finished", about_usd };
    const last_try = { outcome: "failed", failures: 1, why: "It failed.", log: "", usd, cloud };
    const ticket = at({ state: "awaiting_approval", run: null, last_try: last_try as LastTry });
    return said(ticket).because?.replace("Failed once. It failed. ", "");
  };
  expect(words(15, 0.75)).toBe(
    "It counts as $15.00, its whole budget (by its own word, about $0.75).",
  );
  expect(words(15, null)).toBe("It counts as $15.00, its whole budget.");
  expect(words(0, null)).toBe("It cost $0.00.");
});

it("says that a stop is asked for, and offers no other, until GitHub has ended the run", () => {
  const cloud: CloudRunView = { state: "running", about_usd: null, stopping: true };
  const stopping = said(at({ run: run(cloud) }));
  expect(stopping.latest).toBe("Stopping: iStack keeps asking GitHub to end it");
  expect(stopping.actions).toEqual([]);
  expect(said(at({ run: run({ ...cloud, stopping: undefined }) })).actions).toEqual(["stop"]);
});

it("leads to GitHub's list of runs while one may be there that iStack can't find yet", () => {
  const after = (state: CloudRunView["state"], more: Partial<BoardTicket> = {}) => {
    const cloud = { state, about_usd: null };
    const last_try = { outcome: "stopped", failures: 0, why: "", log: "", usd: 15, cloud };
    const all = { state: "awaiting_approval", run: null, last_try, ...more } as BoardTicket;
    return { ...at(all), pr: null, github: "open" } as BoardTicket;
  };
  const unlisted = after("unlisted");
  expect(said(unlisted).actions).toEqual(["approve", "sendBack", "openRuns"]);
  expect(said(after("finished")).actions).toEqual(["approve", "sendBack"]);
  const back = after("unlisted", { state: "needs_user", sent_back: true });
  expect(said(back).actions).toContain("openRuns");
  const links = (repo: string, ticket: BoardTicket) => runsLinks({ repo, tickets: [ticket] });
  expect(links("octo/demo", unlisted)).toEqual(["https://github.com/octo/demo/actions"]);
  expect(links("octo/demo", after("finished"))).toEqual([]);
  expect(links("evil.example/a/b", unlisted)).toEqual([]);
});

it("has a switch for it once the engine has said how it is set", () => {
  const switchFor = (cloud: "on" | "off" | null) =>
    settingsView(
      { ...firstState(), cloud: cloud && { cloud, limit: { minutes: 180, usd: 37.5 } } },
      NOW,
    ).toggles.find(({ id }) => id === "cloud");
  expect(switchFor(null)).toBeUndefined();
  expect(switchFor("off")).toMatchObject({ on: false });
  expect(switchFor("off")?.hint).toMatch(/^Every ticket runs on this Mac\. /);
  expect(switchFor("on")?.on).toBe(true);
  expect(switchFor("on")?.hint).toMatch(/^Tickets run on GitHub's machines\. /);
  // Both before it is switched on and after.
  for (const cloud of ["off", "on"] as const) {
    const hint = switchFor(cloud)?.hint;
    expect(hint).toContain("A run in the cloud ends at 180 minutes or $37.50 at the latest");
    expect(hint).toContain("works by the pstack that iStack ships, not a newer one");
  }
});
