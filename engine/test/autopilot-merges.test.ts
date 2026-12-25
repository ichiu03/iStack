// Where autopilot meets the rules of merging by itself: it lets a covered pull request in past the user's
// yes and past high risk the group passed, and past nothing else. Clashes, the check of what makes a
// change safe, turns and switched-off checks hold it as they do with the user's own setting on.
import { writeFile } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import { type PrWorld, prWorld, SAFE } from "../../test-support/autopilot-world.ts";
import {
  CHANGES,
  type ClashWorld,
  clashWorld,
  SETTLES,
  SHARED,
} from "../../test-support/clash-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { MINUTE } from "../../test-support/merge-world.ts";
import { type QueueWorld, queueWorld } from "../../test-support/queue-world.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";
import type { Board } from "../src/api.ts";
import { ROUTES } from "../src/api.ts";
import { standing } from "../src/conductor/autopilot-work.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { GROUP } from "../src/review/group.ts";

const FLOW = { timeout: 60_000 };
const ship = answer("ship");
const safe = answer("ship", [], SAFE);
const all = (one: unknown) => GROUP.map(() => one);
const RISKY = "engine/src/settings.ts";
const AS_THAT = /hasn't shown what makes it safe, so iStack checks it again as that$/;

/** The user's yes to these tickets on autopilot, merging by itself as it is set. */
const cover = (store: TicketStore, numbers: number[], at: Date) =>
  store.startAutopilot(
    { id: "a", repo: FAKE_REPO, on_at: at.toISOString(), bed: false, words: null },
    numbers,
  );

describe("one covered pull request", FLOW, () => {
  let m: PrWorld;
  afterEach(() => m.close());

  const look = async () => {
    m.pass(5 * MINUTE);
    await m.merges.poll();
    return m.row()?.why ?? null;
  };
  const waiting = () => expect([m.asked(), m.state()]).toEqual([[], "in_review"]);
  const board = async () => (await m.ask("GET", ROUTES.conductorBoard)).body as Board;
  /** Its files make it medium risk though its ticket says low, and its check knew nothing of that. */
  const medium = async (...answers: unknown[]) => {
    m = await prWorld(answers);
    await m.w.review();
    m.userApproves();
    m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
  };
  /** Its agent changed a file that makes it high risk though its ticket says low. */
  const high = async (...answers: unknown[]) => {
    m = await prWorld(answers);
    const head = await m.w.push({ [RISKY]: "x\n" });
    m.w.inStore((store) => store.keepOwnCommit(m.w.key, head, null));
  };

  it("of medium risk doesn't merge before a check has shown what makes it safe", async () => {
    await medium(ship, safe);
    await m.press();
    expect(await look()).toMatch(AS_THAT);
    waiting();
    await m.night.poll();
    expect(await m.isOn()).toBe(true); // that check is iStack's to run
    await m.w.review();
    expect(m.seen).toHaveLength(2);
    await look();
    expect(m.state()).toBe("merged");
  });

  it("of medium risk is the user's when its second check doesn't show that either", async () => {
    await medium(ship, ship);
    await m.press();
    await look();
    await m.w.review();
    await look();
    expect([m.asked(), m.state()]).toEqual([[], "needs_user"]);
    await m.night.poll();
    expect(await m.isOn()).toBe(false);
  });

  it("of medium risk that was checked for it already isn't checked for it again", async () => {
    await medium(ship);
    const { head } = m.w.github;
    m.w.inStore((store) => store.keepRiskCheck({ ...m.w.key, head, risk: "medium" }));
    await m.press();
    expect(await look()).toMatch(/safe, nor has another one, so it waits for you$/);
    waiting();
    await m.night.poll();
    expect(await m.isOn()).toBe(false);
  });

  it("that the user pushed to is theirs, and no check of its risk is paid for", async () => {
    await medium(ship, ship);
    await m.press();
    await m.w.push({ "mine.md": "By hand.\n" });
    await m.w.review();
    await look();
    await m.w.review();
    expect(m.seen).toHaveLength(2);
    waiting();
    const why = "you pushed to it, so merging waits for your yes";
    expect(m.row()).toMatchObject({ why, held: true });
  });

  it("of high risk doesn't merge by a group that nobody asked what makes it safe", async () => {
    // The group looked at it for a dispute, while nothing yet said that it is high risk.
    m = await prWorld([...all(ship), ...all(safe)]);
    const { head } = m.w.github;
    const by = { reviewedHead: head, adapter: "fake-1", model: "fake", costUsd: 0, minutes: 0 };
    const review = { ...answer("fix", ["major"]), ...by };
    const dispute = { attempt: 0, head, at: m.now().toISOString(), review, words: "No." };
    m.w.inStore((store) => store.keepDispute(m.w.key, dispute));
    await m.w.review();
    expect(m.seen.map(({ ticket }) => ticket?.risk)).toEqual(all("low"));
    m.github.files = [{ filename: RISKY, status: "modified" }];
    await m.press();
    expect(await look()).toMatch(AS_THAT);
    waiting();
    await m.w.review();
    expect(m.seen).toHaveLength(2 * GROUP.length);
    await look();
    expect(m.state()).toBe("merged");
  });

  it("of high risk by its files has the group asked that at once", async () => {
    await high(...all(safe));
    await m.press();
    await m.w.review();
    await look();
    expect(m.state()).toBe("merged");
    expect(m.seen.map(({ ticket }) => ticket?.risk)).toEqual(all("high"));
  });

  it("that conflicts with main doesn't merge, and autopilot stays on for its agent to settle that", async () => {
    m = await prWorld([safe]);
    await m.w.review();
    await m.press();
    Object.assign(m.github.view, { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" });
    expect(await look()).toBe("it has conflicts with the branch it goes into");
    waiting();
    await m.night.poll();
    expect(await m.isOn()).toBe(true);
  });

  it("doesn't merge while a check is switched off on GitHub: autopilot says so, and is over", async () => {
    m = await prWorld([safe]);
    await m.w.review();
    m.github.switches.required = ["check"];
    expect((await board()).checks_off).toBeUndefined(); // nothing merges anyway
    await m.press();
    const off = /^a check is switched off on GitHub .* so nothing merges by itself until/;
    expect(await look()).toMatch(off);
    waiting();
    expect((await m.view()).held).toMatch(off);
    expect((await board()).checks_off?.off).toHaveLength(1);
    await m.night.poll();
    expect(await m.isOn()).toBe(false); // only the user can switch it back on
  });
});

describe("a covered pull request among others", FLOW, () => {
  let q: QueueWorld;
  afterEach(() => q.close());

  const merged = () => q.merged.map(({ pr }) => pr);
  const goesOn = async () => {
    await q.review();
    await q.look();
  };

  it("waits for the turn of none that iStack doesn't merge", async () => {
    q = await queueWorld([8, 9, 10]);
    await goesOn(); // #107 goes in; #108's turn begins, #109 is ready and opened before #110
    expect([merged(), q.updated]).toEqual([[107], [108]]);
    await q.m.set("off");
    q.of(10).issue.title = "Ticket 10"; // as the store has it
    q.w.inStore((store) => cover(store, [10], q.m.now()));
    await goesOn();
    expect(q.updated).toEqual([108, 110]);
    await goesOn();
    expect(merged()).toEqual([107, 110]);
  });

  it("keeps autopilot on for the turn of one it covers, however long, and else for hours at most", async () => {
    q = await queueWorld([8, 9]);
    await goesOn();
    expect(q.why(109)).toMatch(/^it goes in after #108 /);
    const stands = () =>
      q.w.inStore((store) => {
        const nine = store.routedTicket(FAKE_REPO, 9);
        if (!nine) throw new Error("no ticket");
        return standing(store, nine, {
          ...{ limits: {} as never, cloud: undefined, now: q.m.now(), main: null },
          ...{ reviews: true, merges: true, undoes: true },
          reviewUsd: () => ({ most: 1, least: 1 }),
        });
      });
    expect(stands()).toBe("outside");
    q.w.inStore((store) => cover(store, [8, 9], q.m.now()));
    expect(stands()).toBe("behind");
  });
});

describe("the turn of a covered pull request that becomes the user's", FLOW, () => {
  let q: QueueWorld;
  afterEach(() => q.close());

  const checkedThrice = () => {
    q.w.inStore((store) => {
      const { head } = q.of(8);
      const [first] = store.retests(FAKE_REPO, 108);
      if (!first) throw new Error("it has had no turn");
      for (const one of ["b", "c"]) store.keepRetest({ ...first, head: one.repeat(40) });
      store.keepOwnCommit({ repo: FAKE_REPO, number: 8 }, head, null);
    });
    q.m.w.github.gain({ "other.md": "Something else.\n" });
  };

  it.each([
    [
      "the user pushed to it",
      () => q.of(8).commit({ "mine.md": "By hand.\n" }),
      /^you pushed to it/,
    ],
    ["it was checked again three times", checkedThrice, /checked it again 3 times already/],
  ])("doesn't end autopilot with the next one left: %s", async (_, then, why) => {
    q = await queueWorld([8, 9]);
    await q.review();
    await q.look(); // #107 goes in, and #108's turn begins
    await q.m.set("off");
    for (const number of [8, 9]) q.of(number).issue.title = `Ticket ${number}`; // as the store has it
    q.w.inStore((store) => cover(store, [8, 9], q.m.now()));
    then();
    await q.review();
    q.m.pass(MINUTE); // #109 isn't due yet
    await q.merges.poll();
    expect(q.why(108)).toMatch(why);
    expect(q.why(109)).toMatch(/^it goes in after #108 /);
    const isOn = async () => {
      await q.m.night.poll();
      return q.w.inStore((store) => store.autopilot(FAKE_REPO) !== undefined);
    };
    expect(await isOn()).toBe(true);
    await q.look(); // its own turn now
    await q.review();
    await q.look();
    expect(q.merged.map(({ pr }) => pr)).toEqual([107, 109]);
    await q.look(); // main passes with it
    expect(await isOn()).toBe(false);
  });
});

describe("a covered high-risk pull request that clashes with what merged since", FLOW, () => {
  let w: ClashWorld;
  afterEach(() => w.close());

  it("has that settled without the user, is checked by the group again, and only then merges", async () => {
    const risky = `mkdir -p engine/src && echo x > ${RISKY}\n${CHANGES}`;
    w = await clashWorld({ "7/1": risky, "7/2": SETTLES }, [TICKET], {}, Array(12).fill(safe));
    await w.finish(TICKET);
    await writeFile(w.file("settings"), "daily_limit=off\nauto_merge=off\n");
    w.read((store) => cover(store, [TICKET], w.clock.now));
    await w.checks();
    expect(w.seen).toHaveLength(GROUP.length);
    await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
    await w.look();
    expect(w.state(TICKET)).toBe("approved");
    await w.run();
    expect(w.runs(TICKET)).toEqual([
      ["pr", null],
      ["pr", 107],
    ]);
    await w.merges.poll();
    expect(w.state(TICKET)).toBe("in_review");
    await w.looks(2);
    expect([w.state(TICKET), w.seen.length]).toEqual(["merged", 2 * GROUP.length]);
  });
});
