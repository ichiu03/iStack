// What a pick of another answer does to the rest of its ticket: undone, it leaves the yes as it was; made, it
// starts the count of tries anew; and on work that merged meanwhile it is a draft, never a build of it.
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import * as reviewed from "../../test-support/review-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { Alfred } from "../src/alfred/alfred.ts";
import { type BoardTicket, ROUTES } from "../src/api.ts";
import { pickTaste } from "../src/conductor/taste.ts";
import { ADAPTERS } from "../src/conductor/workers.ts";
import { startEngine } from "../src/server.ts";

let m: MergeWorld;
afterEach(() => m.close());

const GREEN = { attempt: 1, place: 0, choice: 1 };
const FIX = reviewed.answer("fix", ["major"]);
async function shown() {
  const { body } = await m.ask("GET", ROUTES.conductorBoard);
  return body.tickets[0] as BoardTicket;
}
/** Finished work with a question of taste on it. */
async function start(...answers: unknown[]) {
  m = await mergeWorld(answers);
  m.w.inStore((store) => store.keepTastes({ ...m.w.key, attempt: 1 }, [TASTE]));
}
const pick = (choice = 1) => m.ask("POST", ROUTES.conductorTaste, { ...m.w.key, ...GREEN, choice });
const undo = () => m.ask("POST", ROUTES.conductorUnapprove, m.w.key);
/** The pick's own run doesn't start, as the ticket says something else now: it waits for a yes. */
async function refusedForText() {
  m.w.github.issue.body = "Another thing altogether.";
  await m.ask("POST", ROUTES.conductorDispatch, m.w.key);
  expect(m.state()).toBe("awaiting_approval");
}
const goesOn = { state: "approved", start: { state: expect.stringMatching(/starting|undo/) } };

describe("a pick the user undoes", () => {
  it("leaves the yes there was: the next fix its review asks for starts by itself", async () => {
    await start(FIX);
    await pick();
    await pick(2);
    await undo();
    expect(m.state()).toBe("in_review");
    await m.w.review();
    expect(await shown()).toMatchObject(goesOn);
    expect((await shown()).yes_again).toBeUndefined();
  });

  it("or keeps as it is leaves only that yes, which wasn't to what the ticket is called now", async () => {
    await start(FIX);
    const { body } = m.w.github.issue;
    m.w.github.issue.title = "Say it another way";
    await m.w.sync();
    await pick();
    await refusedForText();
    await m.ask("POST", ROUTES.conductorSendBack, m.w.key);
    expect(m.state()).toBe("in_review");
    m.w.github.issue.body = body;
    await m.w.sync();
    expect(m.w.inStore((s) => s.yes(m.w.key.repo, m.w.key.number)?.same)).toBe(false);
    await m.w.review();
    expect([m.state(), m.seen]).toEqual(["in_review", []]); // so no check of it begins
  });

  it("takes back a yes to a changed ticket with it: a fix of that waits for the user", async () => {
    await start(FIX);
    await pick();
    await refusedForText();
    await m.w.approve();
    await undo();
    expect(m.state()).toBe("in_review");
    await m.w.review();
    expect([m.state(), m.seen]).toEqual(["in_review", []]); // nor does a check of it begin
  });
});

describe("a pick that is made", { timeout: 60_000 }, () => {
  const tries = () => m.w.inStore((s) => s.failedTries(m.w.key.repo, m.w.key.number));

  it("starts the tries anew, and one that isn't doesn't: the first fix of its change isn't the last", async () => {
    await start(FIX, reviewed.answer("ship"), FIX, FIX);
    await m.w.review();
    await m.w.run(); // the fix, by itself: two tries are the most
    await m.w.review();
    m.w.failing.add(3);
    await pick();
    await m.w.run();
    expect([(await shown()).taste?.[0]?.went, tries()]).toEqual(["missed", 1]);
    await pick();
    await m.w.run();
    expect(tries()).toBe(0);
    await m.w.review(); // and asks for a fix of that change
    const ticket = await shown();
    expect(ticket).toMatchObject({ ...goesOn, again: { try: 2, most: 2 } });
    expect(ticket.again?.look).toBeUndefined();
    expect(m.w.inStore((s) => s.fixRounds(m.w.key.repo, m.w.key.number))).toBe(1);
    await m.w.run();
    await m.w.review(); // that one failed too, so the most is reached
    expect((await shown()).again).toMatchObject({ look: true });
  });
});

describe("a pick on work that has merged on GitHub, which iStack hasn't noticed", () => {
  /** The engine's answers with Alfred, who holds the draft. */
  async function withAlfred() {
    const { file, runner, key } = m.w;
    const shared = {
      ...{ registryFile: file("agents.yaml"), settingsFile: file("settings"), repo: key.repo },
      gh: m.gh,
    };
    const alfred = new Alfred({
      ...{ ...shared, storeFile: file("conductor.db"), env: {}, rulesDir: file("rules") },
      ...{ engineFiles: [], agents: ADAPTERS },
      owner: async () => ({ pid: process.pid, started: "" }),
    });
    const server = await startEngine({
      ...{ ...shared, port: 0, build: "test", alfred, ledgerFile: file("ledger.jsonl") },
      ticketsFile: file("conductor.db"),
      dispatch: { runner, places: { workDir: file("work"), runsDir: file("runs") } },
    });
    const { port } = server.address() as AddressInfo;
    return {
      send: async (body: object) => {
        const res = await fetch(`http://127.0.0.1:${port}${ROUTES.conductorTaste}`, {
          ...{ method: "POST", headers: { "content-type": "application/json" } },
          body: JSON.stringify(body),
        });
        return { status: res.status, body: await res.json() };
      },
      stop: async () => {
        await alfred.stop();
        await new Promise<void>((done) => server.close(() => done()));
      },
    };
  }

  it.each(["OPEN", "CLOSED"])(
    "is a draft, and an earlier pick that waits never builds it again (its issue %s)",
    async (issue) => {
      await start(reviewed.answer("ship"));
      const { send, stop } = await withAlfred();
      try {
        await pick();
        m.w.github.merge();
        Object.assign(m.w.github.issue, { state: issue });
        const said = await send({ ...m.w.key, ...GREEN, choice: 2 });
        expect(said).toMatchObject({ status: 200, body: { alfred: { phase: "drafted" } } });
        await m.w.sync();
        const ticket = await shown();
        expect(ticket).toMatchObject({ state: "merged", taste: [{ picked: 2, went: "drafted" }] });
        expect(ticket.start).toBeNull();
        await m.w.dispatch();
        expect(m.w.ticket().attempts).toHaveLength(1);
      } finally {
        await stop();
      }
    },
  );
});

describe("a pick that couldn't be made", () => {
  it("holds a merge that was already looked at: it is asked again as the merge is claimed", async () => {
    await start(reviewed.answer("ship"));
    await m.set("on");
    await m.w.review();
    const { repo, number } = m.w.key;
    let last = false;
    m.github.before = async (args) => {
      if (last || !args.some((arg) => arg.includes("mergeStateStatus"))) return;
      last = true;
      m.w.inStore((store) => {
        pickTaste(store, m.w.key, GREEN, m.now());
        store.missTastes(m.w.key, null);
        store.setState(repo, number, "awaiting_approval", m.now());
        store.setState(repo, number, "in_review", m.now());
      });
    };
    await m.merges.poll();
    expect(last).toBe(true);
    expect(m.asked()).toEqual([]);
    expect(m.state()).toBe("in_review");
  });
});
