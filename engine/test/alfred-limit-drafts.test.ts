// The limit ends his questions only so that a request can't end with no drafts: once it has some, he may
// ask about a change to them however much is used.
import { afterEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
} from "../../test-support/alfred-world.ts";

let a: AlfredWorld | undefined;
afterEach(async () => {
  await a?.close();
  a = undefined;
});

it("past half the limit he may still ask about drafts there are, and they outlive the limit", async () => {
  a = await alfredWorld([
    { answer: question("Which?"), usd: 1.6 },
    { answer: drafts("One"), usd: 0.4 },
    { answer: question("More careful how?"), usd: 0.1 },
    { result: { is_error: true, subtype: "error_max_budget_usd" } },
  ]);
  await a.say("a big, vague thing");
  expect(await a.more("the first")).toMatchObject({ phase: "drafted" });
  expect(await a.more("make it more careful")).toMatchObject({ phase: "asking" });
  const ended = await a.more("fewer retries");
  expect(ended).toMatchObject({ phase: "drafted", drafts: [{ title: "One" }] });
  const told = (await a.claudeCalls()).map(({ stdin }) => stdin.includes("limit for this request"));
  expect(told).toEqual([false, true, false, false]); // told only while there were no drafts
});

it("a question about drafts that nothing is left to answer gives them back, ready to file", async () => {
  a = await alfredWorld([
    { answer: question("Which?"), usd: 1.2 },
    { answer: drafts("One"), usd: 1.2 },
    { answer: question("More careful how?"), usd: 0.57 },
  ]);
  await a.say("a big, vague thing");
  await a.more("the first");
  const ended = await a.more("make it more careful");
  expect(ended).toMatchObject({ phase: "drafted", question: null, drafts: [{ title: "One" }] });
  expect(ended.messages.at(-1)).toMatchObject({ from: "alfred", text: "More careful how?" });
  expect(ended.error).toContain("used up what one request may take ($3.00 or 10 minutes)");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [expect.any(Number)] });
});
