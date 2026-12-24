// A high-risk ticket's plan: its agent's words under their headings, and the box to say what to change.
// The same markup in every look, which styles it by its classes. Markup only.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, MOST_PLAN_TEXT, type PlanPart, type PlanSection } from "../window/view.ts";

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
    plan.asked !== null &&
      h(
        "p",
        { key: "asked", class: "plan-asked", "data-testid": IDS.planAsked },
        h("b", null, "You asked: "),
        plan.asked,
      ),
    plan.form && form(plan.form, act, button),
  );
