// The limit ends his questions only so that a request can't end with no drafts: once it has some, he may
// ask about a change to them however much is used.
import { afterEach, expect, it, vi } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  REPO,
} from "../../test-support/alfred-world.ts";

let a: AlfredWorld | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await a?.close();
  a = undefined;
});
/** `ms` of the request's 10 minutes are used. */
const used = (ms: number) =>
  a?.store((store) => {
    const now = store.alfredRequest(REPO);
    if (now) store.putAlfredRequest({ ...now, ms }, "");
  });

it("past half the limit he may still ask about drafts there are, and they outlive the limit", async () => {
  a = await alfredWorld([
    { answer: question("Which?") },
    { answer: drafts("One") },
    { answer: question("More careful how?") },
    { result: { is_error: true, subtype: "error_during_execution" } },
  ]);
  await a.say("a big, vague thing");
  used(320_000);
  expect(await a.more("the first")).toMatchObject({ phase: "drafted" });
  expect(await a.more("make it more careful")).toMatchObject({ phase: "asking" });
  const ended = await a.more("fewer retries");
  expect(ended).toMatchObject({ phase: "drafted", drafts: [{ title: "One" }] });
  const told = (await a.claudeCalls()).map(({ stdin }) => stdin.includes("limit for this request"));
  expect(told).toEqual([false, true, false, false]); // told only while there were no drafts
});

it("a question about drafts that nothing is left to answer gives them back, ready to file", async () => {
  a = await alfredWorld([
    { answer: question("Which?") },
    { answer: drafts("One") },
    { answer: question("More careful how?") },
  ]);
  await a.say("a big, vague thing");
  await a.more("the first");
  // By the engine's clock his next answer takes all of the 10 minutes, as it comes just before they are over.
  const real = Date.now;
  let ahead = 0;
  vi.spyOn(Date, "now").mockImplementation(() => {
    ahead += 600_000;
    return real() + ahead;
  });
  const ended = await a.more("make it more careful");
  expect(ended).toMatchObject({ phase: "drafted", question: null, drafts: [{ title: "One" }] });
  expect(ended.messages.at(-1)).toMatchObject({ from: "alfred", text: "More careful how?" });
  expect(ended.error).toContain("used up the time one request may take (10 minutes)");
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [expect.any(Number)] });
});
