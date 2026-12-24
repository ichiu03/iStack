// What calls with Alfred have saved: the same in every look, which place, frame and colour it in their
// CSS (the `call-` classes). All of a call's text is a child here, so it is only ever text.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type CallIntakeView,
  type CallQuestionView,
  type CallView,
  IDS,
  MOST_ANSWER,
} from "../window/view.ts";
import { onEnter } from "./alfred-parts.ts";
import { reportedList } from "./problem-parts.ts";
import { madeList } from "./rough-parts.ts";

const NEXT = "Alfred reads it before he asks anything else, on this call or the next.";
const YES = "To file these, say yes to each on the call. A yes button here comes later.";

/** It, or nothing; `look` is the class of its buttons. */
export const callCard = (call: CallView | null | undefined, act: Act, look: string): Child =>
  !!call &&
  h(
    "section",
    {
      ...{ key: "call", class: "call", "data-testid": IDS.call, "data-open": String(call.open) },
      ...{ "aria-label": "Tickets forming, from your calls and your agents", tabindex: "-1" },
    },
    h(
      "button",
      {
        ...{ key: "fold", type: "button", class: "call-fold", "data-testid": IDS.callFold },
        ...{ "aria-expanded": String(call.open), title: call.open ? "Fold it away" : "Show it" },
        onclick: () => act({ do: "foldCall" }),
      },
      h("b", { class: "call-name" }, call.name),
      h("span", { class: "call-summary" }, call.summary),
    ),
    call.open && body(call, act, look),
  );

const body = (call: CallView, act: Act, look: string): VNode => {
  const { error, intakes, passed } = call;
  return h(
    "div",
    {
      ...{ key: "body", class: "call-body", tabindex: "0", role: "group" },
      "aria-label": "Its questions and drafts",
    },
    error !== null &&
      h("p", { key: "error", class: "call-problem", "data-testid": IDS.callError }, error),
    intakes.map((one) => drawIntake(one, act, look)),
    passed.map((one) =>
      h("p", { key: one, class: "call-note", "data-testid": IDS.callPassed }, one),
    ),
    madeList(call.made ?? [], act, look),
    reportedList(call, act, look),
  );
};

const drawIntake = (
  { id, saved, jobs, answered, drafts }: CallIntakeView,
  act: Act,
  look: string,
): VNode =>
  h(
    "section",
    { key: id, class: "call-intake" },
    jobs.map((job) =>
      h(
        "section",
        { key: job.id, class: "call-job", "data-testid": IDS.callJob },
        job.title !== "" && h("h3", null, job.title),
        job.note !== null && h("p", { class: "call-note" }, job.note),
        h(
          "ul",
          null,
          job.questions.map((one) => drawQuestion(one, act, look)),
        ),
      ),
    ),
    answered.map(({ question, answer }) =>
      h("div", { class: "call-job" }, h("p", null, question), yourAnswer(answer)),
    ),
    drafts.length > 0 &&
      h(
        "section",
        { key: "drafts", class: "call-drafts" },
        h("h3", null, "Tickets taking shape"),
        h(
          "ul",
          null,
          drafts.map((one) =>
            h(
              "li",
              { key: one.id, "data-testid": IDS.callDraft },
              h("b", null, one.title),
              one.goal !== null && h("p", null, one.goal),
            ),
          ),
        ),
        h("p", { class: "call-note", "data-testid": IDS.callYes }, YES),
      ),
    h("p", { key: "saved", class: "call-note" }, saved),
  );

const yourAnswer = (answer: string): VNode =>
  h(
    "div",
    { key: "answer", class: "call-answer", "data-testid": IDS.callAnswer },
    h("p", null, h("b", null, "You: "), answer),
    h("p", { class: "call-note" }, NEXT),
  );

const drawQuestion = (one: CallQuestionView, act: Act, look: string): VNode =>
  h(
    "li",
    { key: one.id, class: "call-question", "data-testid": IDS.callQuestion },
    h("p", null, one.text),
    one.answer !== null && !one.typed ? yourAnswer(one.answer) : form(one, act, look),
    one.problem !== null &&
      h(
        "p",
        { key: "problem", class: "call-problem", role: "alert", "data-testid": IDS.callProblem },
        one.problem,
      ),
  );

function form({ id, text, typed, sending }: CallQuestionView, act: Act, look: string): VNode {
  const send = () => act({ do: "sendCallAnswer", id });
  return h(
    "form",
    {
      ...{ key: "form", class: "call-form" },
      onsubmit: (event: Event) => {
        event.preventDefault();
        send();
      },
    },
    h("textarea", {
      class: "call-field",
      ...{ rows: 1, maxlength: MOST_ANSWER, autocomplete: "off", readonly: sending },
      ...{ "data-testid": IDS.callInput, "data-id": id, "aria-label": `Your answer to: ${text}` },
      ...{ placeholder: "Type your answer", value: typed, onkeydown: onEnter(send) },
      oninput: (event: Event) =>
        act({
          ...{ do: "typeCallAnswer", id },
          text: (event.currentTarget as HTMLTextAreaElement).value,
        }),
    }),
    h(
      "button",
      {
        ...{ type: "submit", class: look, disabled: sending || !typed.trim() },
        ...{
          "data-testid": IDS.callSend,
          "data-id": id,
          "aria-label": `Send your answer: ${text}`,
        },
      },
      "Send",
    ),
  );
}
