// Which repo a request to the engine is about, with iStack on two (engine/src/which-repo.ts): the one it
// names, iStack's own when it names none, and none that isn't on.

import { writeFile } from "node:fs/promises";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type BothRepos, bothRepos } from "../../test-support/both-repos-world.ts";
import { ON, OWN, SECOND } from "../../test-support/repo-pair.ts";
import { TICKET } from "../../test-support/review-world.ts";
import { type AutopilotView, type Board, type CloudSetting, ROUTES } from "../src/api.ts";
import { CLOUD_LIMIT } from "../src/conductor/cloud-limits.ts";

const FLOW = { timeout: 60_000 };
const SOON = { timeout: 20_000 };
const NOBODY = "octo/third";
const NO_CLOUD =
  "only iStack's own repo can use the cloud so far, so this one's work runs on this Mac";

let b: BothRepos;
beforeEach(async () => {
  b = await bothRepos({ held: true });
  await b.sync();
  await expect.poll(states, SOON).toEqual(["awaiting_approval", "awaiting_approval"]);
});
afterEach(() => b.close());

const states = () => [b.state(OWN), b.state(SECOND)];

/** Every write that acts on a ticket, a pull request, a draft, a rough version or a talk with Alfred. */
const WRITES = [
  ...[ROUTES.conductorSync, ROUTES.conductorRoute, ROUTES.conductorRequeue],
  ...[ROUTES.conductorReviewAgain, ROUTES.conductorResumeReviews, ROUTES.conductorApprove],
  ...[ROUTES.conductorPlanChange, ROUTES.conductorTaste, ROUTES.conductorReassign],
  ...[ROUTES.conductorEffort, ROUTES.conductorSendBack, ROUTES.conductorUnapprove],
  ...[ROUTES.conductorDispatch, ROUTES.conductorStop, ROUTES.conductorLooked, ROUTES.evidence],
  ...[ROUTES.conductorCopy, ROUTES.conductorWithoutOutside, ROUTES.conductorAskOutside],
  ...[ROUTES.conductorAnswer],
  ...[ROUTES.autopilotOn, ROUTES.autopilotOff, ROUTES.catchUp, ROUTES.catchUpSeen],
  ...[ROUTES.plantedSeen, ROUTES.tryStart, ROUTES.tryStop, ROUTES.callAnswer],
  ...[ROUTES.draftFile, ROUTES.draftDrop, ROUTES.draftRetry, ROUTES.draftSeen],
  ...[ROUTES.roughSeen, ROUTES.roughStop, ROUTES.roughAgain, ROUTES.roughOpen],
  ...[ROUTES.alfredSend, ROUTES.alfredRevise, ROUTES.alfredFile, ROUTES.alfredCancel],
];
/** Every read of the same. */
const READS = [
  ...[
    ROUTES.conductorQueue,
    ROUTES.conductorBoard,
    ROUTES.conductorDecisions,
    ROUTES.conductorRuns,
  ],
  ...[ROUTES.autopilot, ROUTES.catchUp, ROUTES.planted, ROUTES.cloud, ROUTES.calls],
  ...[ROUTES.conductorQuestions],
  ...[ROUTES.drafts, ROUTES.rough, ROUTES.alfred],
];

/** What each of those answers about `repo`, its status and why. */
async function answers(repo: string) {
  const body = { repo, number: TICKET, version: "x", pr: 107, id: "x", text: "x" };
  const all = [
    ...(await Promise.all(WRITES.map((path) => b.post(path, body)))),
    ...(await Promise.all(READS.map((path) => b.ask("GET", `${path}?repo=${repo}`)))),
  ];
  return all.map(({ status, body }) => [status, (body as { error?: string }).error]);
}

it(
  "refuses a repo that iStack isn't on, by every route, and does nothing to iStack's own",
  FLOW,
  async () => {
    const before = b.inStore((s) => s.tickets());
    const no = `this engine works on ${OWN} and ${SECOND}, not ${NOBODY}`;
    expect(await answers(NOBODY)).toEqual([...WRITES, ...READS].map(() => [400, no]));
    await b.settings(`repo.${SECOND}=off\n`);
    const off = `iStack is off for ${SECOND}: the line repo.${SECOND}=on in the settings file turns it on`;
    expect(await answers(SECOND)).toEqual([...WRITES, ...READS].map(() => [409, off]));
    expect(b.inStore((s) => s.tickets())).toEqual(before);
  },
);

it(
  "acts on the ticket of the repo it names, however that is written, and on no other of that number",
  FLOW,
  async () => {
    const { version } = (await b.shown(SECOND))?.waiting ?? {};
    const key = { repo: SECOND.toUpperCase(), number: TICKET };
    expect(await b.post(ROUTES.conductorApprove, { ...key, version })).toMatchObject({
      status: 200,
    });
    expect(states()).toEqual(["awaiting_approval", "approved"]);
    expect(await b.post(ROUTES.conductorUnapprove, key)).toMatchObject({ status: 200 });
    expect(await b.post(ROUTES.conductorSendBack, key)).toMatchObject({ status: 200 });
    expect(states()).toEqual(["awaiting_approval", "needs_user"]);
    // One that names two is about neither.
    const two = `${ROUTES.conductorRequeue}?repo=${OWN}`;
    expect(await b.post(two, key)).toMatchObject({
      status: 400,
      body: { error: `the request names two repos, ${OWN} and ${key.repo}` },
    });
    expect(states()).toEqual(["awaiting_approval", "needs_user"]);
  },
);

it("is about iStack's own when it names none, as it always was", FLOW, async () => {
  const board = await b.get<Board>(ROUTES.conductorBoard);
  expect(board.tickets.map(({ repo }) => repo)).toEqual([OWN]);
  const theirs = b.second.calls.length;
  const ours = b.own.calls.length;
  expect(await b.post(ROUTES.conductorSync)).toMatchObject({ status: 200 });
  expect(b.own.calls.length).toBeGreaterThan(ours);
  expect(b.second.calls).toHaveLength(theirs);
  expect((await b.ask("GET", ROUTES.conductorQueue)).body.awaiting_approval).toMatchObject([
    { repo: OWN, number: TICKET },
  ]);
});

it("says which repos there are, and what waits in each", FLOW, async () => {
  const about = { on: true, wrong: null, running: 0, waiting: 1 };
  expect(await b.repos()).toEqual({
    repos: [
      { ...about, repo: OWN, own: true },
      { ...about, repo: SECOND, own: false },
    ],
    problem: null,
  });
  await b.approve(SECOND);
  await expect
    .poll(async () => (await b.repos()).repos[1], SOON)
    .toMatchObject({ running: 1, waiting: 0 });
  await b.settings(`${ON}repo.octo=on\n`);
  const problem = expect.stringContaining("line 2 of the settings file names no GitHub repo");
  await expect.poll(async () => (await b.repos()).problem, SOON).toEqual(problem);
  expect((await b.repos()).repos[0]).toMatchObject({ repo: OWN, waiting: 1 });
});

it(
  "keeps the cloud off for the second repo, and says so, whatever iStack's own has",
  FLOW,
  async () => {
    await b.settings(`${ON}cloud=on\n`);
    expect(await b.get<CloudSetting>(ROUTES.cloud)).toEqual({ cloud: "on", limit: CLOUD_LIMIT });
    const theirs = await b.get<CloudSetting>(ROUTES.cloud, SECOND);
    expect(theirs).toEqual({ cloud: "off", limit: CLOUD_LIMIT, why: NO_CLOUD });
    expect(await b.ask("PUT", ROUTES.cloud, { repo: SECOND, cloud: "on" })).toEqual({
      status: 409,
      body: { error: NO_CLOUD },
    });
    const { runner } = b.engine();
    expect(await runner.cloudRoom(SECOND)).toBeUndefined();
    expect(await runner.cloudRoom(OWN)).toBeDefined();
    await b.approve(SECOND);
    await expect.poll(b.working, SOON).toEqual([SECOND]); // on this Mac
  },
);

it(
  "tries a change of the repo it names, and closes it as the repo is turned off",
  FLOW,
  async () => {
    const opens = `process.on("SIGTERM", () => { console.log("Closed."); process.exit(0); });
    console.log("The sample app is open. " + process.argv.slice(2).join(" ")); setInterval(() => {}, 1000);`;
    await writeFile(b.file("try.cjs"), opens);
    const trying = async (repo: string) => (await b.get<Board>(ROUTES.conductorBoard, repo)).trying;
    const head = "a".repeat(40);
    await b.post(ROUTES.tryStart, { repo: SECOND, pr: 7, head });
    await expect.poll(() => trying(SECOND), SOON).toMatchObject({ pr: 7, phase: "open" });
    expect((await trying(SECOND))?.says).toContain(`--pr 7 --head ${head} --repo ${SECOND}`);
    expect(await trying(OWN)).toBeUndefined();
    expect((await b.post(ROUTES.tryStop, { repo: OWN })).status).toBe(409);
    await b.settings("");
    await expect.poll(async () => (await b.repos()).repos[1]?.on, SOON).toBe(false);
    await b.settings(ON);
    await expect.poll(async () => (await b.repos()).repos[1]?.on, SOON).toBe(true);
    expect(await trying(SECOND)).toMatchObject({ pr: 7, phase: "closed" });
  },
);

it(
  "ends autopilot's merges in every repo as the user turns merging by itself off",
  FLOW,
  async () => {
    for (const repo of [OWN, SECOND]) {
      await b.approve(repo);
      const { offer } = await b.get<AutopilotView>(ROUTES.autopilot, repo);
      await b.post(ROUTES.autopilotOn, { repo, version: offer?.version, bed: false });
    }
    const merging = () => [OWN, SECOND].map((repo) => b.inStore((s) => s.autopilot(repo)?.merges));
    const before = merging();
    await b.ask("PUT", ROUTES.autoMerge, { auto_merge: "off" });
    expect([before, merging()]).toEqual([
      [true, true],
      [false, false],
    ]);
  },
);

it("gives every repo's waiting ticket the builder's new effort", FLOW, async () => {
  const efforts = () =>
    [OWN, SECOND].map((repo) => b.inStore((s) => s.routedTicket(repo, TICKET)?.route?.effort));
  expect(efforts()).toEqual(["medium", "medium"]);
  expect(await b.ask("PUT", ROUTES.roles, { role: "builder", effort: "high" })).toMatchObject({
    status: 200,
  });
  expect(efforts()).toEqual(["high", "high"]);
});
