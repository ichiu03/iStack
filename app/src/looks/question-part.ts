// What an agent asks the user about the product, in its own words: a button for each answer, its own first,
// and a box for the user's own. The same markup in every look, which styles it by its classes. Markup only.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type AskedQuestion,
  IDS,
  MOST_ANSWER_TEXT,
  type QuestionSection,
} from "../window/view.ts";
import { sayBox } from "./say-box.ts";

const answers = ({ id, question, options, decide }: AskedQuestion, act: Act, button: string) => {
  const press = (key: string, label: string, said: { choice: number } | { decide: true }) => ({
    ...{ key, type: "button", class: `${button} taste-other`, "data-testid": IDS.questionPick },
    ...{ "data-id": key, onclick: () => act({ do: "answerAgent", question: id, said }), label },
  });
  const item = (
    key: string,
    says: string,
    mark: string | null,
    said: Parameters<typeof press>[2],
  ) => {
    const { label, ...props } = press(key, says, said);
    return h(
      "li",
      { key, class: "taste-answer" },
      h("button", props, label, mark !== null && h("span", { class: "taste-mark" }, mark)),
    );
  };
  return h(
    "ul",
    { class: "taste-answers", "aria-label": question },
    options.map(({ label, mark }, i) => item(`${id}-${i}`, label, mark, { choice: i })),
    decide !== null && item(`${id}-decide`, decide, null, { decide: true }),
  );
};

const box = (
  question: string,
  now: NonNullable<AskedQuestion["form"]>,
  act: Act,
  look: string,
): VNode =>
  sayBox(
    now,
    {
      ...{ label: "Or say it in your own words", button: "Send this answer" },
      ...{ most: MOST_ANSWER_TEXT, ids: [IDS.questionText, IDS.questionSend] },
      typed: (text) => act({ do: "typeAnswer", question, text }),
      send: () => act({ do: "answerAgent", question, said: "typed" }),
    },
    look,
  );

const oneOf = (one: AskedQuestion, act: Act, button: string): VNode =>
  h(
    "div",
    { key: one.id, class: "taste-one", "data-testid": IDS.question, "data-id": one.id },
    h("h4", null, one.question),
    one.answer !== null
      ? h(
          "p",
          { class: "plan-asked", "data-testid": IDS.questionAnswer },
          h("b", null, "You answered: "),
          one.answer,
        )
      : h(
          "p",
          { class: "taste-note", "data-testid": IDS.questionWhy },
          h("b", null, "If it guesses wrong: "),
          one.why,
        ),
    one.form !== null &&
      one.waits.length > 0 &&
      h(
        "p",
        { class: "taste-note", "data-testid": IDS.questionWaits },
        h("b", null, "Waits for it: "),
        one.waits.join(" "),
      ),
    one.form !== null && answers(one, act, button),
    one.form !== null && box(one.id, one.form, act, button),
  );

/** The questions' part of a ticket; `button` is the look's class for a button that isn't the main one. */
export const questionPart = (
  asked: QuestionSection | null | undefined,
  act: Act,
  button: string,
): Child =>
  asked &&
  h(
    "section",
    { key: "questions", class: "taste", "data-testid": IDS.questions, "aria-label": asked.label },
    h("h3", null, asked.label),
    asked.says !== null &&
      h("p", { key: "says", class: "taste-says", "data-testid": IDS.questionSays }, asked.says),
    asked.questions.map((one) => oneOf(one, act, button)),
    asked.change !== null &&
      h(
        "p",
        { key: "change", class: "taste-note", "data-testid": IDS.questionChange },
        asked.change,
      ),
  );
