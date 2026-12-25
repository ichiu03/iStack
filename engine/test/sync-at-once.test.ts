import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, fakeGh, issue, world } from "../../test-support/github-fake.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";

const NOW = new Date("2026-12-25T09:00:00Z");
const TRIAGE = ["status:triage"];

describe("tickets GitHub's list leaves out", () => {
  let store: TicketStore;
  beforeEach(() => {
    store = openStore(":memory:");
  });
  afterEach(() => store.close());

  /** The first check knew 1 to 14; since then 1 to 12 left the list, 3 of them deleted, and 20 is new. */
  async function later() {
    const all = Array.from({ length: 14 }, (_, i) => issue(i + 1, TRIAGE));
    await syncTickets(
      store,
      fakeGh(() => world(...all)),
      FAKE_REPO,
      NOW,
    );
    const left = all.slice(3).map((one) => (one.number > 12 ? one : { ...one, labels: [] }));
    return fakeGh(() => world(...left, issue(20, TRIAGE)));
  }

  it("are asked about a few at a time, so a new one doesn't wait for each in turn", async () => {
    const gh = await later();
    let [now, most] = [0, 0];
    await syncTickets(
      store,
      async (args) => {
        now += 1;
        most = Math.max(most, now);
        await new Promise(setImmediate);
        now -= 1;
        return gh(args);
      },
      FAKE_REPO,
      NOW,
    );
    expect(most).toBe(6);
    const tickets = store.tickets();
    expect(tickets.map(({ number }) => number)).toEqual(
      [...Array(14).keys()].map((n) => n + 1).concat(20),
    );
    expect(tickets.filter(({ github }) => github === "gone").map(({ number }) => number)).toEqual([
      1, 2, 3,
    ]);
  });

  it("leave the store as it was when GitHub fails on one of them", async () => {
    const gh = await later();
    const before = store.tickets();
    const failing = syncTickets(
      store,
      async (args) => {
        if (args[2] === "9") throw new Error("HTTP 502");
        return gh(args);
      },
      FAKE_REPO,
      NOW,
    );
    await expect(failing).rejects.toThrow("HTTP 502");
    expect(store.tickets()).toEqual(before);
  });
});
