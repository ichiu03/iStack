// The second repo turned off in the settings, or one that iStack can't work on, with an engine on both
// (engine/src/other-repos.ts): what runs there ends, nothing new starts, and iStack's own work goes on.
import { afterEach, expect, it, vi } from "vitest";
import {
  type BothOptions,
  type BothRepos,
  bothRepos,
  looksOf,
  ON,
  OWN,
  SECOND,
  type Trouble,
} from "../../test-support/both-repos-world.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";
import { type AutopilotView, ROUTES, UNDO_MS } from "../src/api.ts";
import { Merges } from "../src/conductor/merges.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import { Starts } from "../src/conductor/starts.ts";

const FLOW = { timeout: 60_000 };
const SOON = { timeout: 20_000 };
const OFF = `repo.${SECOND}=off\n`;
const MERGE = "auto_merge=on\n";

const closing: BothRepos[] = [];
afterEach(async () => {
  for (const one of closing.splice(0)) await one.close();
  vi.restoreAllMocks();
});

async function world(options: BothOptions = {}) {
  const b = await bothRepos(options);
  closing.push(b);
  await b.sync();
  await expect.poll(() => b.state(OWN), SOON).toBe("awaiting_approval");
  return b;
}
const states = (b: BothRepos) => [b.state(OWN), b.state(SECOND)];
const isOn = async (b: BothRepos) => (await b.repos()).repos.map(({ on }) => on);

/** Has the settings say that, and the engine know it. */
async function turned(b: BothRepos, line: string) {
  await b.settings(`${line}${MERGE}`);
  await expect.poll(() => isOn(b), SOON).toEqual([true, line === ON]);
}

it(
  "off ends no run there, and starts no review of what it made until it is on again",
  FLOW,
  async () => {
    const looks = looksOf(Reviews);
    const b = await world({ held: true });
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    for (const repo of [OWN, SECOND]) await b.approve(repo);
    await expect.poll(b.working, SOON).toEqual([OWN, SECOND]);
    await turned(b, OFF);
    await b.go();
    await expect.poll(() => states(b), SOON).toEqual(["merged", "in_review"]);
    expect(b.attempts(SECOND)).toMatchObject([{ outcome: "pr" }]);
    await looks();
    expect(b.seen.map(({ pr }) => pr.repo)).toEqual([OWN]);
    await turned(b, ON);
    await expect.poll(() => b.state(SECOND), SOON).toBe("merged");
  },
);

it(
  "nor does it end a review there, whose change waits to be merged until it is on again",
  FLOW,
  async () => {
    const looks = looksOf(Merges);
    let letGo = () => {};
    const going = new Promise<void>((done) => {
      letGo = done;
    });
    const review = () => going.then(() => answer("ship"));
    const b = await world({ review });
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    await b.approve(SECOND);
    await expect.poll(() => b.seen.length, SOON).toBe(1);
    await turned(b, OFF);
    letGo();
    await expect
      .poll(() => b.inStore((s) => s.latestReview(SECOND, TICKET))?.verdict, SOON)
      .toBe("ship");
    await looks();
    expect(b.second.calls.filter((args) => args.join(" ").startsWith("pr merge"))).toEqual([]);
    expect(b.state(SECOND)).toBe("in_review");
    await turned(b, ON);
    await expect.poll(() => b.state(SECOND), SOON).toBe("merged");
  },
);

it(
  "nor does it start what was approved there just before, though it does once it is on",
  FLOW,
  async () => {
    const looks = looksOf(Starts);
    const b = await world();
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    const version = (await b.shown(SECOND))?.waiting?.version;
    const key = { repo: SECOND, number: TICKET };
    await b.post(ROUTES.conductorApprove, { ...key, version, start: true });
    b.pass(-2 * UNDO_MS); // its time to undo is still on as the repo goes off
    await turned(b, OFF);
    b.pass(3 * UNDO_MS);
    await looks();
    expect([b.state(SECOND), b.attempts(SECOND)]).toEqual(["approved", []]);
    await turned(b, ON);
    b.pass(60_000);
    await expect.poll(() => b.state(SECOND), SOON).toBe("merged");
  },
);

it(
  "ends autopilot there, which the user turns on again, and leaves iStack's own on",
  FLOW,
  async () => {
    const b = await world({ held: true });
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    for (const repo of [OWN, SECOND]) {
      await b.approve(repo);
      const { offer } = await b.get<AutopilotView>(ROUTES.autopilot, repo);
      const yes = { repo, version: offer?.version, bed: false };
      expect(await b.post(ROUTES.autopilotOn, yes)).toMatchObject({ status: 200 });
    }
    const on = () => [OWN, SECOND].map((repo) => b.inStore((s) => s.autopilot(repo)?.repo));
    expect(on()).toEqual([OWN, SECOND]);
    await turned(b, OFF);
    await expect.poll(on, SOON).toEqual([OWN, undefined]);
    await turned(b, ON);
    expect(on()).toEqual([OWN, undefined]);
  },
);

it.each<[Trouble, RegExp]>([
  ["refused", /^GitHub doesn't show octo\/second to this Mac's login: check its name/],
  ["empty", /^octo\/second is empty: it needs a first commit/],
  ["no lockfile", /^octo\/second has no pnpm-lock\.yaml at its top/],
])(
  "one that is %s says so for itself alone, and is worked on once that is put right",
  FLOW,
  async (trouble, words) => {
    const b = await world({ trouble });
    await expect.poll(async () => (await b.repos()).repos[1]?.wrong, SOON).toMatch(words);
    expect((await b.repos()).repos[0]).toMatchObject({ repo: OWN, on: true, wrong: null });
    await b.approve(OWN);
    await expect.poll(() => b.state(OWN), SOON).toBe("merged");
    expect(b.state(SECOND)).toBeUndefined();
    b.second.trouble = null;
    b.pass(60_000);
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    expect((await b.repos()).repos[1]).toMatchObject({ on: true, wrong: null, waiting: 1 });
  },
);

it(
  "a run waits with the reason while the repo it is for has no lockfile, and loses no try",
  FLOW,
  async () => {
    const b = await world();
    await expect.poll(() => b.state(SECOND), SOON).toBe("awaiting_approval");
    b.second.trouble = "no lockfile";
    b.pass(3 * 60_000);
    await expect.poll(async () => (await b.repos()).repos[1]?.wrong, SOON).toBeTruthy();
    expect(await b.approve(SECOND)).toMatchObject({ status: 200 });
    await expect
      .poll(async () => (await b.shown(SECOND))?.start, SOON)
      .toMatchObject({ state: "retrying", why: expect.stringContaining("has no pnpm-lock.yaml") });
    expect([b.state(SECOND), b.attempts(SECOND)]).toEqual(["approved", []]);
    b.second.trouble = null;
    b.pass(60_000);
    await expect.poll(async () => (await b.repos()).repos[1]?.wrong, SOON).toBeNull();
    b.pass(60_000);
    await expect.poll(() => b.state(SECOND), SOON).toBe("merged");
  },
);
