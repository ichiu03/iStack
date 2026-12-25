// Product questions (engine/src/conductor/questions.ts) with iStack at work on two repos, whose tickets, runs and
// questions all have the same numbers.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type BothRepos, bothGoing, closeAll, SOON } from "../../test-support/both-repos-world.ts";
import { OWN, SECOND } from "../../test-support/repo-pair.ts";
import { TICKET } from "../../test-support/review-world.ts";
import { type OpenQuestions, ROUTES } from "../src/api.ts";

afterEach(closeAll);

const ASKED = { [OWN]: "Which colour?", [SECOND]: "Which size?" };

/** What the agent at work in a repo was told of its questions; "" for nothing yet. */
async function told(b: BothRepos, repo: string): Promise<string> {
  const runs = b.file(`runs/${repo}`);
  const box = (await readdir(runs)).find((name) => name.endsWith(".playbooks"));
  const file = join(runs, box ?? "", "answers.md");
  return existsSync(file) ? readFile(file, "utf8") : "";
}

it("a question and its answer stay in the repo whose agent asked", async () => {
  const b = await bothGoing({ held: true });
  for (const repo of [OWN, SECOND]) {
    await expect.poll(() => b.state(repo), SOON).toBe("awaiting_approval");
    await b.approve(repo);
  }
  await expect.poll(b.working, SOON).toEqual([OWN, SECOND]);
  for (const [repo, question] of Object.entries(ASKED)) {
    const one = { question, options: ["This", "That"], why: "All of it hangs on it.", waits: [] };
    const [run] = b.attempts(repo);
    b.inStore((s) => {
      const body = s.approvedBody(repo, TICKET)?.hash ?? "";
      if (run) s.askUser(run, one, body, b.now().toISOString());
    });
  }
  const open = async (repo: string) =>
    (await b.get<OpenQuestions>(ROUTES.conductorQuestions, repo)).questions.map((one) => [
      one.repo,
      one.question,
    ]);
  expect(await open(OWN)).toEqual([[OWN, ASKED[OWN]]]);
  expect(await open(SECOND)).toEqual([[SECOND, ASKED[SECOND]]]);

  const said = { repo: SECOND, number: TICKET, attempt: 1, place: 0, text: "As big as it gets" };
  expect(await b.post(ROUTES.conductorAnswer, said)).toMatchObject({ status: 200 });
  expect([await open(OWN), await open(SECOND)]).toEqual([[[OWN, ASKED[OWN]]], []]);
  await expect.poll(() => told(b, SECOND), SOON).toContain(said.text);
  await expect.poll(() => told(b, OWN), SOON).toContain(ASKED[OWN]);
  expect(await told(b, OWN)).not.toMatch(/size|big|second/i);
  expect(await told(b, SECOND)).not.toMatch(/colour|owner\/repo/i);
});
