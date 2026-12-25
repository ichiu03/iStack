// What a call about the second repo can do through the skill's scripts, with an engine at work on both: they
// name the repo of the copy the call is in, so that iStack answers for that one and not for its own.
import { mkdir, writeFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import {
  type BothOptions,
  type BothRepos,
  bothRepos,
  SOON,
} from "../../test-support/both-repos-world.ts";
import { ASKED } from "../../test-support/question-file.ts";
import { OWN, SECOND } from "../../test-support/repo-pair.ts";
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

/** Both repos on, and what a call in a copy of the second gets from a script. */
async function theirCall(options: BothOptions = {}) {
  const world = await bothRepos({ held: true, ...options });
  b = world;
  const copy = await callCopy(world.file("theirs"), "Octo/Second");
  const env = { GIT_DIR: `${copy}/.git`, ISTACK_SETTINGS: world.file("settings") };
  const say = (name: string, args: string[], input?: string) =>
    runSkillScript(name, args, world.engine().port, env, input);
  return { b: world, say };
}

it("reads out and answers the questions of its own repo's agents", SCRIPTS, async () => {
  const { b, say } = await theirCall();
  await b.sync();
  for (const repo of [OWN, SECOND]) {
    await expect.poll(() => b.state(repo), SOON).toBe("awaiting_approval");
    await b.approve(repo);
  }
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

it("still turns iStack's own autopilot off, and not its own repo's", SCRIPTS, async () => {
  const { b, say } = await theirCall();
  await b.sync();
  for (const repo of [OWN, SECOND]) {
    await expect.poll(() => b.state(repo), SOON).toBe("awaiting_approval");
    await b.approve(repo);
    const { offer } = await b.get<AutopilotView>(ROUTES.autopilot, repo);
    await b.post(ROUTES.autopilotOn, { repo, version: offer?.version, bed: false });
  }
  const on = () => [OWN, SECOND].map((repo) => !!b.inStore((s) => s.autopilot(repo)));
  expect(on()).toEqual([true, true]);
  expect(await say("autopilot.sh", ["--off"])).toMatchObject({ code: 0 });
  expect(on()).toEqual([false, true]);
});
