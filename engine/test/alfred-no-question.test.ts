// Drafts may leave "question" out. Claude Code turns an answer that breaks the schema down by itself, so
// while the schema asked for it he wrote every changed draft twice.
import { afterEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
} from "../../test-support/alfred-world.ts";
import type { Schema } from "../src/review/result.ts";

let a: AlfredWorld | undefined;
afterEach(async () => {
  await a?.close();
  a = undefined;
});

/** Those drafts as he answers them, with only the keys say and drafts. */
function bare(...titles: string[]) {
  const { say, drafts: written } = drafts(...titles);
  return { say, drafts: written };
}

it("drafts with no question are taken the first time, and claude is told they fit", async () => {
  a = await alfredWorld([{ answer: question("Which?") }, { answer: bare("One") }]);
  await a.say("a thing");
  expect(await a.more("the first")).toMatchObject({
    ...{ phase: "drafted", question: null, error: null },
    drafts: [{ title: "One" }],
  });
  const calls = await a.claudeCalls();
  expect(calls).toHaveLength(2); // one for each message: no second try
  const { args } = calls[1] ?? { args: [] };
  const schema: Schema = JSON.parse(args[args.indexOf("--json-schema") + 1] ?? "{}");
  expect(schema.required).toEqual(["say", "drafts"]);
  expect(Object.keys(schema.properties ?? {})).toEqual(["say", "question", "drafts"]);
});

it("no question and no drafts is still no answer", async () => {
  a = await alfredWorld([{ answer: bare() }]);
  expect(await a.say("a thing")).toMatchObject({ phase: "failed", drafts: [] });
  expect((await a.claudeCalls())[1]?.stdin).toContain("answer with one question or with drafts");
});
