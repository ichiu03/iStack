// The one fresh reader of his first drafts: a claude of its own, inside the request's limits, that gets
// only the drafts, the repo and the checklist. What it finds goes back to Alfred once, and the user
// never loses drafts to it.
import { afterEach, expect, it, vi } from "vitest";
import {
  type AlfredWorld,
  alfredWorld,
  type ClaudeCall,
  drafts,
  question,
} from "../../test-support/alfred-world.ts";
import { ROUTES } from "../src/api.ts";

let a: AlfredWorld;
afterEach(async () => {
  vi.restoreAllMocks();
  await a.close();
});

const GAPS = ["Draft 1: which README, there are two?"];
const UNREAD = "Nobody else has read these drafts.";
const flag = ({ args }: ClaudeCall, name: string) => args[args.indexOf(name) + 1] ?? "";
const titles = (now: { drafts: { title: string }[] }) => now.drafts.map(({ title }) => title);
/** Begins a request, and waits until the reader is at its drafts. */
async function reading(): Promise<string | null> {
  await a.reader({ hang: true });
  const { body } = await a.call(ROUTES.alfredSend, { text: "a thing" });
  await expect.poll(async () => (await a.readerCalls()).length, { timeout: 15_000 }).toBe(1);
  return body.request;
}

it("someone else reads his first drafts once, with only them, the repo and the checklist", async () => {
  a = await alfredWorld([{ answer: drafts("One", "Two") }, { answer: drafts("Three") }]);
  await a.say("a thing only the user and Alfred know of");
  expect(titles(await a.more("make it one"))).toEqual(["Three"]);
  const calls = await a.readerCalls();
  expect(calls).toHaveLength(1);
  const [call] = calls as [ClaudeCall];
  expect(call.stdin).toContain('"title": "One"');
  expect(call.stdin).toContain('"title": "Two"');
  expect(call.stdin).not.toContain("only the user and Alfred know of");
  const system = flag(call, "--append-system-prompt");
  expect(system).toContain("# Readiness checklist");
  expect(system).not.toContain("# Ticket schema");
  expect(flag(call, "--tools")).toBe("Read,Glob,Grep");
  expect(call.args).not.toContain("--max-budget-usd");
  expect(call.clone).toContain("AGENTS.md");
  const told = flag((await a.claudeCalls())[0] as ClaudeCall, "--append-system-prompt");
  expect(told).not.toContain("Be the fresh reader yourself");
});

it("what it finds goes back to Alfred, whose next drafts the user gets, all of it counted", async () => {
  a = await alfredWorld([{ answer: drafts("Vague") }, { answer: drafts("Clear") }]);
  await a.reader({ answer: { gaps: GAPS }, usd: 0.1 });
  const now = await a.say("a thing");
  expect(now).toMatchObject({ phase: "drafted", usd: 0.6 });
  expect(titles(now)).toEqual(["Clear"]);
  expect(now.messages.at(-1)?.text).toBe("Here is what I drafted.");
  expect((await a.claudeCalls())[1]?.stdin).toContain(JSON.stringify(GAPS, null, 1));
  expect(await a.readerCalls()).toHaveLength(1);
});

it("a gap that is the user's choice is asked, and the drafts wait for the answer, not read again", async () => {
  a = await alfredWorld([
    ...[{ answer: drafts("Vague") }, { answer: question("Which README?") }],
    { answer: drafts("Clear") },
  ]);
  await a.reader({ answer: { gaps: GAPS } });
  const asked = await a.say("a thing");
  expect(asked).toMatchObject({ phase: "asking", question: { text: "Which README?" } });
  expect(titles(asked)).toEqual(["Vague"]);
  const now = await a.more("the first");
  expect(now.phase).toBe("drafted");
  expect(titles(now)).toEqual(["Clear"]);
  expect(await a.readerCalls()).toHaveLength(1);
});

it.each([
  ["it fails", { result: { is_error: true, subtype: "error_during_execution" } }, 0.25],
  ["it answers something else", { answer: { fine: true } }, 0.25],
  ["the day's limit is reached before it", { answer: { gaps: GAPS } }, 200],
])("when %s, the drafts are there and Alfred says nobody else read them", async (_, turn, usd) => {
  a = await alfredWorld([{ answer: drafts("One"), usd }]);
  await a.reader(turn);
  const now = await a.say("a thing");
  expect(now).toMatchObject({ phase: "drafted", error: null });
  expect(titles(now)).toEqual(["One"]);
  expect(now.messages.at(-1)?.text).toBe(`Here is what I drafted.\n\n${UNREAD}`);
  expect(await a.readerCalls()).toHaveLength(usd > 1 ? 0 : 1);
});

it("gaps he can't put right are told to the user, with the drafts as they were", async () => {
  a = await alfredWorld([{ answer: drafts("Vague") }, { result: { is_error: true } }]);
  await a.reader({ answer: { gaps: GAPS } });
  const now = await a.say("a thing");
  expect(now).toMatchObject({ phase: "drafted", error: null });
  expect(titles(now)).toEqual(["Vague"]);
  expect(now.messages.at(-1)?.text).toContain(`aren't put right:\n- ${GAPS[0]}`);
});

it("the request's time running out while it reads leaves the drafts", async () => {
  a = await alfredWorld([{ answer: drafts("One") }]);
  const time = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(time.signal);
  await reading();
  expect(await a.state()).toMatchObject({
    ...{ phase: "thinking", speaking: "Someone fresh is reading the drafts." },
  });
  time.abort(new DOMException("too late", "TimeoutError"));
  await a.alfred.idle();
  const now = await a.state();
  expect(now.phase).toBe("drafted");
  expect(titles(now)).toEqual(["One"]);
  expect(now.messages.at(-1)?.text).toContain(UNREAD);
});

it("a cancel while it reads ends the request", async () => {
  a = await alfredWorld([{ answer: drafts("One") }]);
  const request = await reading();
  await a.call(ROUTES.alfredCancel, { request });
  await a.alfred.idle();
  expect(await a.state()).toMatchObject({ phase: "cancelled", drafts: [] });
});
