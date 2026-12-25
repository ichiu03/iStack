// What an agent asks the user about the product, in every look: its own words, its own answer first, a
// button for each answer, and what they answered.
import { describe, expect, it } from "vitest";
import { LOOKS, type QuestionView } from "../../engine/src/api.ts";
import { words } from "../../test-support/markup.ts";
import { drawnTicket } from "../../test-support/ticket-drawn.ts";
import { IDS } from "../src/window/view.ts";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const ASKED: QuestionView = {
  ...{ attempt: 2, place: 0, question: "Should a guest see the prices?", by: "Molly" },
  ...{ options: ["No, only members", "Yes, everyone"], why: "The whole page" },
  waits: ["The page shows it."],
};
const run = { attempt: { started_at: "2026-12-24T11:59:30Z", usd: 0.1, model: "m" }, log_tail: [] };
const start = {
  state: "question",
  at: "2026-12-24T12:00:00Z",
  why: "the rest of it waits for your answer to its question",
};

describe.each(LOOKS)("a question about the product, in %s", (look) => {
  const drawn = (state: "running" | "approved", ...questions: QuestionView[]) =>
    drawnTicket(look, NOW, state, {
      ...{ questions, category: "needs_yes" },
      ...(state === "running" ? { run } : { start }),
    });

  it("is asked in its agent's own words while the rest goes on, with a button for each answer", () => {
    const { by, text, press } = drawn("running", ASKED);
    expect(by(IDS.advice)).toEqual([]); // its agent's own is there
    expect(words(by(IDS.questions)[0] ?? "")).toContain("A question for you, in Molly's own words");
    expect(text(IDS.questionSays)).toEqual([
      "Only what is named here waits for your answer. The rest goes on.",
    ]);
    expect(text(IDS.questionWhy)).toEqual(["If it guesses wrong: The whole page"]);
    expect(text(IDS.questionWaits)).toEqual(["Waits for it: The page shows it."]);
    const picks = by(IDS.questionPick);
    expect(picks.map(words)).toEqual([
      "No, only membersMolly's pick",
      "Yes, everyone",
      "Let Molly decide",
    ]);
    expect(picks.flatMap((node) => press(node))).toEqual([
      { do: "answerAgent", question: "2-0", said: { choice: 0 } },
      { do: "answerAgent", question: "2-0", said: { choice: 1 } },
      { do: "answerAgent", question: "2-0", said: { decide: true } },
    ]);
  });

  it("holds a ticket whose other work is done, and says so", () => {
    const { text } = drawn("approved", ASKED);
    expect(text(IDS.questionSays)).toEqual([]);
    expect(text(IDS.because)).toEqual(["The rest of it waits for your answer to its question."]);
  });

  it("keeps what the user answered in sight, with nothing left to press", () => {
    const { by, text } = drawn("running", { ...ASKED, answer: "Only members" });
    expect(text(IDS.questionAnswer)).toEqual(["You answered: Only members"]);
    expect(text(IDS.questionChange)).toEqual([
      "To change an answer, stop the work and edit the ticket on GitHub: its text counts over what you answered.",
    ]);
    expect(drawn("running", ASKED).by(IDS.questionChange)).toEqual([]);
    expect([IDS.questionPick, IDS.questionText, IDS.questionSays].flatMap(by)).toEqual([]);
  });
});
