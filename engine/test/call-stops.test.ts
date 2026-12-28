// "Stop" on a call once a ticket's work is finished and being checked (stopHeard, conductor/call-yes.ts): nothing
// fixes it or merges it after that. Over the engine's routes, with a pretend GitHub (test-support/merge-world.ts).
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { answer, answersAll, PR, TICKET } from "../../test-support/review-world.ts";
import { TASTE } from "../../test-support/taste-file.ts";
import { type Attempt, ROUTES } from "../src/api.ts";
import { isToLookAt } from "../src/conductor/catch-up-picks.ts";
import { toUser } from "../src/conductor/route.ts";
import type { AttemptEnd } from "../src/conductor/store.ts";
import type { ReviewInput } from "../src/review/port.ts";

let m: MergeWorld;
afterEach(() => m.close());

const stop = () => m.ask("POST", ROUTES.conductorHeardStop, { repo: FAKE_REPO, number: TICKET });
const says = (text: string) => ({ status: 200, body: { says: text } });
const STOPPED = says(`#${TICKET} is stopped. It waits for you in the window.`);
const hasYes = () => m.w.inStore((store) => store.yes(FAKE_REPO, TICKET));

/** What their "stop" may come to, by what the ticket's pull request waits for then, and what comes of that later. */
const WAITING: [string, () => Promise<unknown>, () => void][] = [
  ["as all of it passed", () => m.w.review(), () => {}],
  [
    "before the work on another answer they picked begins",
    async () => {
      await m.w.review();
      m.w.inStore((store) => store.keepTastes({ ...m.w.key, attempt: 1 }, [TASTE]));
      await m.ask("POST", ROUTES.conductorTaste, { ...m.w.key, attempt: 1, place: 0, choice: 1 });
      expect(m.state()).toBe("approved");
    },
    () => {},
  ],
  [
    "before a fix of its red run begins, which is green later",
    async () => {
      m.w.github.ci = "red";
      await m.w.review();
      expect(m.state()).toBe("approved");
    },
    () => {
      m.w.github.ci = "green";
    },
  ],
];
it.each(WAITING)("merges nothing after it %s", { timeout: 60_000 }, async (_, get, later) => {
  m = await mergeWorld([answer("ship"), safely()]);
  await m.set("on");
  await get();
  expect(hasYes()).toBeDefined();
  expect(await stop()).toEqual(STOPPED);
  later();
  for (let look = 0; look < 3; look++) {
    await m.w.review();
    await m.merges.poll();
    m.pass(MINUTE);
  }
  expect(m.asked()).toEqual([]);
  expect([m.state(), hasYes()]).toEqual(["needs_user", undefined]);
  expect(isToLookAt(m.w.ticket()?.route?.reason ?? "")).toBe(true);
});

describe("a fix that began and whose yes they took back", () => {
  /** How that leaves the ticket, its run `ended` so: with a run in the cloud, or another iStack's, after the answer. */
  async function stopped(ended: Pick<Attempt, "outcome" | "reason">) {
    m = await mergeWorld([answer("ship"), safely()]);
    m.w.github.ci = "red";
    await m.w.review();
    m.pass(MINUTE);
    m.w.inStore((store) => {
      const { repo, number } = m.w.key;
      const [first] = store.attempts(repo, number);
      const at = m.now().toISOString();
      const run = { ...(first as Attempt), attempt: 2, session: "s-2", fix_pr: PR, started_at: at };
      store.startAttempt(run);
      store.dropYes(m.w.key);
      store.endAttempt(run, { ended_at: at, ...ended, pr: null, usd: 1 } as AttemptEnd);
      store.setState(repo, number, "awaiting_approval", m.now());
    });
    m.pass(MINUTE);
  }

  it.each([
    { outcome: "stopped" as const, reason: "you stopped it" },
    { outcome: "orphaned" as const, reason: "the engine shut down" },
  ])("waits, also once there is nothing left to fix: $outcome", async (ended) => {
    await stopped(ended);
    m.w.github.ci = "green";
    await m.w.review();
    await m.w.review();
    expect([m.state(), m.seen]).toEqual(["awaiting_approval", []]);
  });

  it("goes on by itself after their Review again", async () => {
    await stopped({ outcome: "stopped", reason: "you stopped it" });
    m.w.inStore((store) => toUser(store, m.w.key, "as it was", m.now()));
    expect((await m.w.reviewAgain()).status).toBe(200);
    await m.w.review(); // red still
    expect(m.state()).toBe("awaiting_approval");
    m.w.github.ci = "green";
    await m.w.review();
    await m.w.review();
    expect(m.state()).toBe("in_review");
    expect(m.seen.length).toBeGreaterThan(0);
  });
});

it("starts no fix after it, also when it came as the reviewer was reading", async () => {
  const saidAsItReads = async (input: ReviewInput) => {
    expect(await stop()).toEqual(STOPPED);
    return answersAll(answer("fix"), input);
  };
  m = await mergeWorld([saidAsItReads]);
  await m.w.review();
  expect(m.w.inStore((store) => store.latestReview(FAKE_REPO, TICKET)?.verdict)).toBe("fix");
  expect([m.state(), hasYes()]).toEqual(["needs_user", undefined]);
});

it("says when it comes too late: as GitHub merges it, and after", { timeout: 60_000 }, async () => {
  m = await mergeWorld([answer("ship"), safely()]);
  await m.w.review();
  await m.set("on");
  const merge = m.github.merge;
  m.github.merge = async (head) => {
    const error = `PR #${PR} is being merged right now, so it is too late to stop it`;
    expect(await stop()).toEqual({ status: 409, body: { error } });
    await merge(head);
  };
  await m.merges.poll();
  expect(m.state()).toBe("merged");
  expect(hasYes()).toBeDefined(); // for another try, should its merge be undone
  expect(await stop()).toEqual(says(`#${TICKET} is merged already, so there is nothing to stop.`));
  expect(hasYes()).toBeUndefined();
});
