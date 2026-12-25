// What a ticket's agent wrote for the user, in its own words, and what they can say to it. A high-risk
// ticket's plan, under its headings, with the box to say what to change; and on finished work the questions of
// taste it answered itself, with the answer that stands and a button for each of the others. The same markup
// in every look, which styles it by its classes. Markup only.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  IDS,
  MOST_PLAN_TEXT,
  type PlanPart,
  type PlanSection,
  type TasteOption,
  type TasteSection,
  type TicketView,
} from "../window/view.ts";

const partOf = ({ id, label, lines, missing }: PlanPart): VNode =>
  h(
    "div",
    { key: id, class: "plan-part", "data-testid": IDS.planPart, "data-id": id },
    h("h4", null, label),
    missing !== null
      ? h("p", { class: "plan-missing" }, missing)
      : h(
          "ul",
          null,
          lines.map((line, i) => h("li", { key: String(i) }, line)),
        ),
  );

const form = (
  { text, busy, canSend }: NonNullable<PlanSection["form"]>,
  act: Act,
  button: string,
): VNode =>
  h(
    "form",
    {
      ...{ key: "form", class: "plan-form" },
      onsubmit: (event: Event) => {
        event.preventDefault();
        act({ do: "changePlan" });
      },
    },
    h(
      "label",
      null,
      h("span", null, "What to change in the plan"),
      h("textarea", {
        ...{
          rows: 2,
          class: "plan-text",
          "data-testid": IDS.planText,
          maxlength: MOST_PLAN_TEXT,
          value: text,
        },
        ...{ placeholder: "For example: keep a copy of the old file", disabled: busy },
        oninput: (event: Event) =>
          act({ do: "typePlan", text: (event.currentTarget as HTMLTextAreaElement).value }),
      }),
    ),
    h(
      "button",
      { type: "submit", class: button, "data-testid": IDS.planChange, disabled: !canSend },
      "Ask for this change",
    ),
  );

/** The plan's part of a ticket; `button` is the look's class for a button that isn't the main one. */
export const planPart = (plan: PlanSection | null | undefined, act: Act, button: string): Child =>
  plan &&
  h(
    "section",
    { key: "plan", class: "plan", "data-testid": IDS.plan, "aria-label": plan.label },
    h("h3", null, plan.label),
    plan.says.map((line) =>
      h("p", { key: line, class: "plan-says", "data-testid": IDS.planSays }, line),
    ),
    plan.parts.map(partOf),
    plan.whole !== null &&
      h(
        "details",
        { key: "whole", class: "plan-whole", "data-testid": IDS.planWhole },
        h("summary", null, "The whole plan"),
        h("pre", { tabindex: "0", "aria-label": "The whole plan" }, plan.whole),
      ),
    plan.asked !== null &&
      h(
        "p",
        { key: "asked", class: "plan-asked", "data-testid": IDS.planAsked },
        h("b", null, "You asked: "),
        plan.asked,
      ),
    plan.form && form(plan.form, act, button),
  );

interface Drawn {
  act: Act;
  /** The look's class for a button that isn't the main one. */
  button: string;
  canPick: boolean;
}

const optionOf = ({ id, label, on, mark }: TasteOption, { act, button, canPick }: Drawn): VNode =>
  h(
    "li",
    { key: id, class: "taste-answer" },
    mark !== null
      ? h(
          "p",
          { class: "taste-kept", "data-testid": on ? IDS.tasteNow : IDS.tasteNext, "data-id": id },
          h("b", null, label),
          h("span", { class: "taste-mark" }, mark),
        )
      : h(
          "button",
          {
            ...{
              type: "button",
              class: `${button} taste-other`,
              "data-testid": IDS.tastePick,
              "data-id": id,
            },
            ...{ disabled: !canPick, onclick: () => act({ do: "pickTaste", option: id }) },
          },
          label,
        ),
  );

/** The questions' part of a ticket; `button` is the look's class for a button that isn't the main one. */
export const tastePart = (
  taste: TasteSection | null | undefined,
  act: Act,
  button: string,
): Child =>
  taste &&
  h(
    "section",
    { key: "taste", class: "taste", "data-testid": IDS.taste, "aria-label": taste.label },
    h("h3", null, taste.label),
    taste.says !== null &&
      h("p", { key: "says", class: "taste-says", "data-testid": IDS.tasteSays }, taste.says),
    taste.questions.map(({ id, question, options, note }) =>
      h(
        "div",
        { key: id, class: "taste-one", "data-testid": IDS.tasteQuestion, "data-id": id },
        h("h4", null, question),
        h(
          "ul",
          { class: "taste-answers", "aria-label": question },
          options.map((option) => optionOf(option, { act, button, canPick: taste.canPick })),
        ),
        note !== null && h("p", { class: "taste-note", "data-testid": IDS.tasteNote }, note),
      ),
    ),
  );

/** The heading over what the group of fresh agents came to. */
export const CHECKERS = "Fresh agents";

/** What each of the group of fresh agents came to, in the look's own `section`; null for a ticket that got one. */
export const checkersPart = (
  { checkers }: TicketView,
  section: (heading: string, body: VNode) => VNode,
): VNode | null =>
  checkers
    ? section(
        CHECKERS,
        h(
          "div",
          { class: "checkers", "data-testid": IDS.checkers },
          h("p", null, checkers.title),
          h(
            "ul",
            { class: "tests" },
            checkers.lines.map((line, i) =>
              h("li", { key: String(i), "data-testid": IDS.checker }, line),
            ),
          ),
        ),
      )
    : null;

/** The heading over why finished work went without pstack. */
export const NO_PSTACK = "Without pstack";

/** That, in the look's own `section`; null for work that was made with pstack. */
export const noPstackPart = (
  { withoutPstack }: TicketView,
  section: (heading: string, body: VNode) => VNode,
): VNode | null =>
  withoutPstack
    ? section(NO_PSTACK, h("p", { "data-testid": IDS.withoutPstack }, withoutPstack))
    : null;
