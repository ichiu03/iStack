// What a call about the second repo can do through the skill's scripts, with an engine at work on both: they
// name the repo of the copy the call is in, so that iStack answers for that one and not for its own.
import { mkdir, writeFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import {
  approveBoth,
  type BothOptions,
  type BothRepos,
  bothRepos,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { bodyOf, callFiling } from "../../test-support/call-filing.ts";
import { issue } from "../../test-support/github-fake.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { ON, OWN, SECOND } from "../../test-support/repo-pair.ts";
import { seedProblem } from "../../test-support/review-seed.ts";
import { callCopy } from "../../test-support/rough-claude.ts";
import { runSkillScript } from "../../test-support/skill-script.ts";
import { type AgentDrafts, type AutopilotView, type OpenQuestions, ROUTES } from "../src/api.ts";
import { takeQuestions } from "../src/conductor/questions.ts";

const SCRIPTS = { timeout: 90_000 };
let b: BothRepos | undefined;
afterEach(async () => {
  await b?.close();
  b = undefined;
});

const theirCall = (options?: BothOptions) => callIn(SECOND, options);
/** Both repos on, and what a call in a copy of `repo` gets from a script, in `own`'s copy of the skill. */
async function callIn(repo: string, options: BothOptions = {}, own = OWN) {
  const world = await bothRepos({ held: true, ...options });
  b = world;
  const copy = await callCopy(world.file("call"), repo === SECOND ? "Octo/Second" : repo);
  const env = { GIT_DIR: `${copy}/.git`, ISTACK_SETTINGS: world.file("settings") };
  const say = (name: string, args: string[], input?: string) =>
    runSkillScript(name, args, world.engine().port, env, input, own);
  return { b: world, say };
}

it("reads out and answers the questions of its own repo's agents", SCRIPTS, async () => {
  const { b, say } = await theirCall();
  await b.sync();
  await approveBoth(b);
  await expect.poll(b.working, SOON).toEqual([OWN, SECOND]);
  b.inStore((s) => {
    for (const repo of [OWN, SECOND]) {
      const [run] = s.attempts(repo, 7);
      const one = { ...ASKED, question: repo === OWN ? "Ours?" : "Theirs?" };
      if (run) takeQuestions(s, run, JSON.stringify([one]), b.now());
    }
  });
  const { said } = await say("agent-questions.sh", []);
  expect(said).toContain('"Theirs?"');
  expect(said).not.toContain("Ours?");
  expect(await say("agent-questions.sh", ["--pick", "7-1-0", "1"])).toMatchObject({ code: 0 });
  const open = async (repo: string) =>
    (await b.get<OpenQuestions>(ROUTES.conductorQuestions, repo)).questions.length;
  expect([await open(OWN), await open(SECOND)]).toEqual([1, 0]);
  // Off, iStack says so, and not that there are none.
  await b.settings(`repo.${SECOND}=off\n`);
  expect(await say("agent-questions.sh", [])).toEqual({
    ...{ code: 1, said: expect.stringContaining("Not done: iStack is off for octo/second") },
  });
});

it("drops a draft of its own repo's", SCRIPTS, async () => {
  // No ticket comes from GitHub, so that those here stay as they are.
  const { b, say } = await theirCall({ trouble: "no lockfile" });
  b.inStore((s) => {
    for (const repo of [OWN, SECOND])
      seedProblem(s, { repo, number: 7, title: "It", body: "It." }, b.file(""), "It can't.");
  });
  const drafts = async (repo: string) => (await b.get<AgentDrafts>(ROUTES.drafts, repo)).drafts;
  for (const repo of [OWN, SECOND])
    await expect.poll(async () => (await drafts(repo)).length, SOON).toBe(1);
  const [one] = await drafts(SECOND);
  expect(await say("agent-drafts.sh", ["--drop", one?.id ?? ""])).toEqual({
    ...{ code: 0, said: "Dropped." },
  });
  expect([(await drafts(OWN)).length, (await drafts(SECOND)).length]).toEqual([1, 0]);
});

it("is told that a rough version is made now, unless iStack is off there", SCRIPTS, async () => {
  const { b, say } = await theirCall();
  await expect.poll(async () => (await b.repos()).repos.length, SOON).toBe(2);
  await mkdir(b.file("drafts"));
  const ask = () => say("rough.sh", ["--build", "A list", b.file("drafts")], "Which is best?");
  expect((await ask()).said).toMatch(/^rough-[0-9a-f]{8}: iStack makes it now/);
  await writeFile(b.file("settings"), `repo.${SECOND}=off\n`);
  expect((await ask()).said).toContain(`iStack is on ${OWN} and this is about another repo`);
});

it.each([
  ["another repo's copy", SECOND, OWN],
  ["iStack's own copy", OWN, SECOND],
])(
  "going to bed on a call in %s is about that repo, and says so",
  SCRIPTS,
  async (_in, repo, other) => {
    const { b, say } = await callIn(repo);
    await b.sync();
    await approveBoth(b);
    const on = (of: string) => b.inStore((s) => s.autopilot(of));
    const alone = `This is about ${repo} alone, none of your other repos.`;
    const { offer } = await b.get<AutopilotView>(ROUTES.autopilot, repo);
    const { said } = await say("autopilot.sh", []);
    expect(said).toContain(`${alone}\nAutopilot is off.\n`);
    expect(said).toContain(`Say this back, and wait for their yes: ${offer?.says}`);
    const words = "I'm going to bed";
    const turned = await say("autopilot.sh", ["--on", offer?.version ?? "", words]);
    expect(turned).toMatchObject({ code: 0, said: expect.stringContaining(alone) });
    expect(on(repo)).toMatchObject({ bed: true, words });
    expect(on(other)).toBeFalsy();

    const theirs = await b.get<AutopilotView>(ROUTES.autopilot, other);
    await b.post(ROUTES.autopilotOn, { repo: other, version: theirs.offer?.version, bed: false });
    expect((await say("autopilot.sh", ["--off"])).said).toContain(`${alone}\nAutopilot is off.`);
    expect([!!on(repo), !!on(other)]).toEqual([false, true]);
  },
);

it("goes to bed for another repo with that one's own copy of the skill too", SCRIPTS, async () => {
  const { b, say } = await callIn(SECOND, {}, SECOND);
  await b.sync();
  await approveBoth(b);
  const { offer } = await b.get<AutopilotView>(ROUTES.autopilot, SECOND);
  await say("autopilot.sh", ["--on", offer?.version ?? "", "I'm going to bed"]);
  const on = [OWN, SECOND].map((repo) => b.inStore((s) => !!s.autopilot(repo)));
  expect(on).toEqual([false, true]);
});

it(
  "hears another repo's agents alone with that one's own copy of the skill too",
  SCRIPTS,
  async () => {
    const { b, say } = await callIn(SECOND, {}, SECOND);
    await b.sync();
    await approveBoth(b);
    await expect.poll(b.working, SOON).toHaveLength(2);
    b.inStore((s) => {
      const asks = (repo: string, question: string) =>
        s
          .attempts(repo, 7)
          .map((run) => takeQuestions(s, run, JSON.stringify([{ ...ASKED, question }]), b.now()));
      asks(OWN, "Ours?");
      asks(SECOND, "Theirs?");
    });
    const { said } = await say("agent-questions.sh", []);
    expect([said.includes("Ours?"), said.includes("Theirs?")]).toEqual([false, true]);
  },
);

it("drops another repo's draft with that one's own copy of the skill too", SCRIPTS, async () => {
  const { b, say } = await callIn(SECOND, { trouble: "no lockfile" }, SECOND);
  const ticket = { repo: SECOND, number: 7, title: "It", body: "It." };
  b.inStore((s) => seedProblem(s, ticket, b.file(""), "It can't."));
  const ids = async () =>
    (await b.get<AgentDrafts>(ROUTES.drafts, SECOND)).drafts.map(({ id }) => id);
  await expect.poll(ids, SOON).toHaveLength(1);
  const { said } = await say("agent-drafts.sh", ["--drop", ...(await ids())]);
  expect([said, await ids()]).toEqual(["Dropped.", []]);
});

it(
  "starts and stops the ticket of the call's repo, not the one like it in the other",
  SCRIPTS,
  async () => {
    const world = await bothRepos({ held: true, settings: ON });
    b = world;
    const env = { ISTACK_SETTINGS: world.file("settings"), FIRST: "7" };
    const call = await callFiling(world.file("a-call"), SECOND, env);
    const labels = ["status:triage", "type:docs", "risk:low"];
    const same = { ...issue(7, labels, { title: "Sort the list" }), body: bodyOf() };
    for (const { github } of [world.own, world.second]) github.issue = same;
    await world.sync();
    await expect.poll(() => world.state(SECOND), SOON).toBe("awaiting_approval");
    await call.draft("01");
    const { port } = world.engine();
    const states = () => [OWN, SECOND].map((repo) => world.state(repo));

    const { said } = await call.file(port, "01", "yes", "--to", SECOND);
    expect(said).toContain("#7 is filed, and starts now.");
    expect(states()).toEqual(["awaiting_approval", "approved"]);
    expect(await call.run("stop.sh", ["7"], port)).toMatchObject({ code: 0 });
    expect(states()).toEqual(["awaiting_approval", "awaiting_approval"]);

    // While something is wrong with their repo nothing starts there, so it says that instead.
    world.second.trouble = "no lockfile";
    world.pass(3 * 60_000);
    await expect.poll(async () => (await world.repos()).repos[1]?.wrong, SOON).toBeTruthy();
    const later = await call.file(port, "01", "yes", "--to", SECOND);
    expect(later.said).toContain(
      `#7 is filed, and has your yes, but can't start yet: ${SECOND} has no pnpm-lock.yaml at its top`,
    );
    expect(later.said).not.toContain("starts now");
  },
);
