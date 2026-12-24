// Alfred's questions end before his limits do, so a long grilling still gets its drafts; and what he is
// told about the questions a small change and "just file it" get.
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  issue,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";
import { ROUTES } from "../src/api.ts";

let a: AlfredWorld;
beforeEach(async () => {
  a = await alfredWorld([{ answer: question("Which?") }], { issues: [issue(7)] });
});
afterEach(() => a.close());

const DRAFT_NOW = "The limit for this request is near. Answer with drafts now, not a question";
const lastCall = async () => (await a.claudeCalls()).at(-1);
/** The system prompt he was last given, on one line. */
async function told(): Promise<string> {
  const args = (await lastCall())?.args ?? [];
  return (args[args.indexOf("--append-system-prompt") + 1] ?? "").replace(/\s+/g, " ");
}

it("he keeps asking under half the dollars, and is told to draft from half on", async () => {
  await a.answer([
    { answer: question("Which?"), usd: 0.7 },
    { answer: question("Where?"), usd: 0.8 },
    { answer: drafts("One") },
  ]);
  await a.say("a big, vague thing");
  expect((await lastCall())?.stdin).not.toContain(DRAFT_NOW);
  expect(await a.more("the first")).toMatchObject({ phase: "asking" });
  expect((await lastCall())?.stdin).not.toContain(DRAFT_NOW); // $0.70 of $3
  expect(await a.more("here")).toMatchObject({ phase: "drafted" });
  expect((await lastCall())?.stdin).toContain(DRAFT_NOW); // $1.50 of $3
});

it.each([
  [280_000, false],
  [300_000, true],
])("after %i ms of his 10 minutes, told to draft: %s", async (ms, near) => {
  await a.say("a big, vague thing");
  a.store((store) => {
    const now = store.alfredRequest(REPO);
    if (now) store.putAlfredRequest({ ...now, ms }, "");
  });
  await a.more("the first");
  expect((await lastCall())?.stdin.includes(DRAFT_NOW)).toBe(near);
});

it("a change to a filed ticket is asked only what it leaves open, with no reframe", async () => {
  await a.answer([{ answer: drafts("One") }]);
  await a.call(ROUTES.conductorSync, {});
  await a.call(ROUTES.conductorRoute, {});
  await a.call(ROUTES.conductorSendBack, { repo: REPO, number: 7 });
  await a.after(ROUTES.alfredRevise, { repo: REPO, number: 7, text: "make it size M" });
  const prompt = await told();
  expect(prompt).toContain("so your first answer needs no reframe and no question");
  expect(prompt).toContain("Give exactly one draft");
  expect(prompt).toContain("A change to drafts, or to a ticket already filed, isn't a new request");
});

it('"just file it" is the yes to one ticket once the user has heard it, and not before', async () => {
  await a.say("a thing");
  expect(await told()).toContain(
    '"Go", "just file it", "your call" or the like ends the questions, even in the first message',
  );
  expect(await told()).toContain(
    "It isn't a yes to a ticket they haven't heard; once they have, it is, for that one ticket.",
  );
});
