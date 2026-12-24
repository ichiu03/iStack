// A ticket's decision log: the parts every look shares, laid out and styled as "What you missed" is
// (the `report-` classes of report-parts.ts). All its text is a child, so it is only ever text.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type DecisionsView,
  type DecisionView,
  IDS,
  type TicketView,
} from "../window/view.ts";

/** On the ticket: the button that opens it, whose class is `look`, or that there is none. */
export function decisionLine({ decisions }: TicketView, act: Act, look: string): Child {
  if (!decisions) return null;
  const { kept, text } = decisions;
  if (!kept) {
    return h("p", { key: "decisions", class: "decisions", "data-testid": IDS.noDecisions }, text);
  }
  const more = { type: "button", class: look, "data-testid": IDS.openDecisions };
  const open = h("button", { ...more, onclick: () => act({ do: "openDecisions" }) }, text);
  return h("div", { key: "decisions", class: "decisions" }, open);
}

/** The logs of its runs, or what stands in for them. */
export const decisionBody = ({ waiting, error, runs }: DecisionsView): Child[] => [
  waiting !== null && h("p", { key: "wait", class: "report-wait", role: "status" }, waiting),
  error !== null && h("p", { key: "error", class: "report-error", role: "alert" }, error),
  runs.length > 0 &&
    h(
      "div",
      {
        ...{ key: "runs", class: "report-list", "data-testid": IDS.decisions },
        ...{ tabindex: "0", role: "group", "aria-label": "The decisions" },
      },
      runs.map(({ id, label, note, rows }) =>
        h(
          "section",
          { key: id, class: "report-group", "aria-label": label },
          h("h3", null, label),
          note !== null && h("p", { class: "report-why" }, note),
          rows.length > 0 && h("ol", null, rows.map(drawRow)),
        ),
      ),
    ),
];

const drawRow = ({ id, tag, decision, facts }: DecisionView): VNode =>
  h(
    "li",
    { key: id, class: "report-entry", "data-testid": IDS.decision },
    h("p", { class: "report-title" }, decision),
    h("p", { class: "report-tag" }, tag),
    facts.map(({ label, text }) =>
      h("p", { key: label, class: "report-why" }, h("b", null, `${label}: `), text),
    ),
  );
