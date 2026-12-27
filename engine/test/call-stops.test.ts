// "Stop" on a call once a ticket's work is finished and being checked (stopHeard, conductor/call-yes.ts): nothing
// fixes it or merges it after that. Over the engine's routes, with a pretend GitHub (test-support/merge-world.ts).
import { afterEach, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { answer, answersAll, PR, TICKET } from "../../test-support/review-world.ts";
import { ROUTES } from "../src/api.ts";
import type { ReviewInput } from "../src/review/port.ts";

let m: MergeWorld;
afterEach(() => m.close());

const stop = () => m.ask("POST", ROUTES.conductorHeardStop, { repo: FAKE_REPO, number: TICKET });
const says = (text: string) => ({ status: 200, body: { says: text } });
const STOPPED = says(`#${TICKET} is stopped. It waits for you in the window.`);
const hasYes = () => m.w.inStore((store) => store.yes(FAKE_REPO, TICKET));

it("merges nothing after it, though all of it passed", { timeout: 60_000 }, async () => {
  m = await mergeWorld([answer("ship"), safely()]);
  await m.w.review();
  await m.set("on");
  expect(hasYes()).toBeDefined();
  expect(await stop()).toEqual(STOPPED);
  for (let look = 0; look < 3; look++) {
    await m.merges.poll();
    m.pass(MINUTE);
  }
  expect(m.asked()).toEqual([]);
  expect([m.state(), hasYes()]).toEqual(["needs_user", undefined]);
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
  expect(await stop()).toEqual(says(`#${TICKET} is merged already, so there is nothing to stop.`));
});
