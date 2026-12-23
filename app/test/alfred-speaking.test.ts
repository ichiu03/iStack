// Alfred's words while he writes them, in his panel's messages.
import { expect, test } from "vitest";
import type { AlfredState } from "../../engine/src/api.ts";
import { alfredView, type Now } from "../src/window/alfred-view.ts";

const thinking: AlfredState = {
  ...{ phase: "thinking", request: "r1", revises: null, question: null, drafts: [], version: null },
  messages: [{ from: "user", text: "Search is slow", at: "2026-12-22T12:00:00Z" }],
  ...{ filed: [], error: null, usd: 0, public_repo: true },
};
const shown = (state: AlfredState, over: Partial<Now> = {}) =>
  alfredView({
    ...{ text: "", state, pending: null, cancelling: false, revising: null, next: null },
    ...{ trouble: null, away: null, hint: null, unread: false, news: false },
    ...over,
  }).messages;

test("what he is saying shows as his message, in one place while it grows", () => {
  const first = shown({ ...thinking, speaking: "I'll look" });
  expect(first.map(({ from, text }) => [from, text])).toEqual([
    ["user", "Search is slow"],
    ["alfred", "I'll look"],
  ]);
  const more = shown({ ...thinking, speaking: "I'll look at the search." });
  expect(more.map(({ id }) => id)).toEqual(first.map(({ id }) => id));
});

test("what he said in the end takes its place as a message of its own", () => {
  const partial = shown({ ...thinking, speaking: "Which list" }).at(-1);
  const at = "2026-12-22T12:00:10Z";
  const messages = [...thinking.messages, { from: "alfred" as const, text: "Which list?", at }];
  const question = { id: "q1", text: "Which list?", choices: [] };
  const done = shown({ ...thinking, phase: "asking", messages, question });
  expect(done).toHaveLength(2);
  expect(done.at(-1)?.text).toBe("Which list?");
  expect(done.at(-1)?.id).not.toBe(partial?.id);
});

test("nothing of his shows before he has said anything, nor under a question about a ticket", () => {
  expect(shown(thinking)).toHaveLength(1);
  const revising = { ticket: { repo: "o/r", number: 12 }, number: "#12" };
  const asked = shown({ ...thinking, speaking: "I'll look" }, { revising });
  expect(asked.map(({ text }) => text)).toEqual(["What should change in #12?"]);
});
