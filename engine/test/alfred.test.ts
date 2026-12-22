// Alfred over HTTP, with a fake claude and a fake gh: a request from the user's words through his
// questions to drafts, and how he is run.
import { afterEach, expect, it } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  drafts,
  question,
  ticketBody,
} from "../../test-support/alfred-world.ts";

let a: AlfredWorld;
afterEach(() => a.close());

it("a clear request goes straight to a draft, and nothing is written to GitHub", async () => {
  a = await alfredWorld([{ answer: drafts("Say how to start") }]);
  expect(await a.state()).toMatchObject({ phase: "idle", request: null });
  const now = await a.say("the readme should say how to start it");
  expect(now).toMatchObject({
    ...{ phase: "drafted", question: null, filed: [], error: null, usd: 0.25, public_repo: true },
    drafts: [
      {
        ...{ title: "Say how to start", goal: "The README says how to start.", number: null },
        reasoning: "New users get stuck.",
        done: [{ id: "C1", text: "README has a Start section.", check: "`grep Start README.md`" }],
      },
    ],
  });
  expect(now.drafts[0]?.body).toContain(ticketBody());
  expect(now.messages.map(({ from, text }) => [from, text])).toEqual([
    ["user", "the readme should say how to start it"],
    ["alfred", "Here is what I drafted."],
  ]);
  expect(await a.count("issue")).toBe(0);
});

it("a vague request gets one question, and its answer leads to drafts", async () => {
  a = await alfredWorld([
    { answer: question("Which page?", ["The home page", "Settings"]) },
    { answer: drafts("Fix it") },
  ]);
  const asked = await a.say("make it nicer");
  expect(asked).toMatchObject({
    phase: "asking",
    question: { text: "Which page?", choices: ["The home page", "Settings"] },
    drafts: [],
    version: null,
  });
  expect(await a.more("Settings")).toMatchObject({ phase: "drafted", question: null, usd: 0.5 });
  expect((await a.claudeCalls())[1]?.stdin).toContain("Which page?");
});
