// "What you missed", and the results' line on what the user approved: the parts every look shares. Each look
// frames and colours them its own way; its CSS styles the `report-` classes here. All the report's text is a
// child, so it is only ever text.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  IDS,
  type ReportEntry,
  type ReportGroup,
  type ReportPanelView,
  type ReportProof,
  type ReportView,
  type ResultsView,
  type View,
} from "../window/view.ts";

/** The bar's button for it, with a "New" mark while there is one to read. */
export const openReport = ({ report, panel }: View, act: Act, look: string, icon: VNode): VNode =>
  h(
    "button",
    {
      ...{ key: "report", type: "button", class: `${look} report-open` },
      ...{ "data-testid": IDS.openReport, "aria-label": report.label, title: report.label },
      "aria-expanded": String(panel === "report"),
      onclick: () => act({ do: "panel", panel: "report" }),
    },
    icon,
    report.isNew &&
      h(
        "span",
        { class: "report-new", "data-testid": IDS.reportNew, "aria-hidden": "true" },
        "New",
      ),
  );

/** Asks for a new one; `look` is the class of its button. */
export const makeReport = ({ waiting }: ReportPanelView, act: Act, look: string): VNode =>
  h(
    "button",
    {
      ...{ key: "make", type: "button", class: look, "data-testid": IDS.makeReport },
      ...{ disabled: waiting !== null, onclick: () => act({ do: "makeReport" }) },
    },
    "Make a new one",
  );

/** The report, or what stands in for it; `look` is the class of its buttons. */
export const reportBody = (view: ReportPanelView, act: Act, look: string): Child[] => [
  view.waiting !== null &&
    h(
      "p",
      { key: "wait", class: "report-wait", role: "status", "data-testid": IDS.reportWaiting },
      view.waiting,
    ),
  view.error !== null &&
    h(
      "p",
      { key: "error", class: "report-error", role: "alert", "data-testid": IDS.reportError },
      view.error,
    ),
  view.report && drawReport(view.report, act, look),
];

const drawReport = (
  { id, summary, period, stale, groups, spent }: ReportView,
  act: Act,
  look: string,
) =>
  h(
    "div",
    {
      ...{ key: id, class: "report-list", "data-testid": IDS.report },
      ...{ tabindex: "0", role: "group", "aria-label": "The report" },
    },
    h("p", { class: "report-summary", "data-testid": IDS.reportSummary }, summary),
    h("p", { class: "report-period" }, period),
    stale !== null && h("p", { class: "report-stale", "data-testid": IDS.reportStale }, stale),
    groups.map((group) => drawGroup(group, act, look)),
    spent !== null && h("p", { class: "report-spent", "data-testid": IDS.reportSpent }, spent),
  );

const drawGroup = ({ id, label, entries }: ReportGroup, act: Act, look: string): VNode =>
  h(
    "section",
    {
      ...{ key: id, class: `report-group report-${id}`, "aria-label": label },
      ...{ "data-testid": IDS.reportGroup, "data-id": id },
    },
    h("h3", null, `${label} `, h("span", { class: "report-count" }, entries.length)),
    h(
      "ul",
      null,
      entries.map((entry) => drawEntry(entry, act, look)),
    ),
  );

const drawEntry = (entry: ReportEntry, act: Act, look: string): VNode => {
  const { id, number, title, tag, what, advice, risk, todo, why, said } = entry;
  return h(
    "li",
    { key: id, class: "report-entry", "data-testid": IDS.reportEntry, "data-id": id },
    h("p", { class: "report-title" }, h("b", null, number), ` ${title}`),
    tag !== null && h("p", { class: "report-tag" }, tag),
    what !== null && h("p", { class: "report-what" }, what),
    advice && drawAdvice(advice),
    risk !== null && h("p", { class: "report-risk", "data-testid": IDS.reportRisk }, risk),
    todo !== null && h("p", { class: "report-todo", "data-testid": IDS.reportTodo }, todo),
    why !== null && h("p", { class: "report-why" }, why),
    said !== null && h("p", { class: "report-said" }, said),
    lines(entry.notes),
    entry.proof && drawProof(entry.proof, id),
    h(
      "div",
      { class: "report-buttons" },
      entry.buttons.map((one) =>
        h(
          "button",
          {
            ...{ key: one.id, type: "button", class: look, "data-testid": IDS.reportButton },
            ...{ "data-id": `${id}-${one.id}`, onclick: () => act(one.intent) },
          },
          one.label,
        ),
      ),
    ),
  );
};

const drawAdvice = ({ pick, why }: NonNullable<ReportEntry["advice"]>): VNode =>
  h(
    "p",
    { class: "report-advice", "data-testid": IDS.reportAdvice },
    h("b", { class: "report-pick" }, pick),
    ` ${why}`,
  );

const lines = (all: string[]): Child =>
  all.length > 0 &&
  h(
    "ul",
    { class: "report-notes" },
    all.map((one) => h("li", null, one)),
  );

/** Folded by the page itself, which keeps it open through every redraw. */
const drawProof = ({ done, review, notes }: ReportProof, id: string): VNode =>
  h(
    "details",
    { class: "report-proof" },
    h("summary", { "data-testid": IDS.reportProof, "data-id": id }, "Proof and review"),
    done.map((one) =>
      h(
        "p",
        { key: one.id, class: "report-done", "data-proved": String(one.proved) },
        one.text,
        h("span", null, one.proof),
      ),
    ),
    h("p", { class: "report-why" }, h("b", null, "Review: "), review[0]),
    lines([...review.slice(1), ...notes]),
  );

/** Among the results: how long the user looks before a yes, and which of those went wrong later. */
export const approvalsLine = ({ approvals }: ResultsView, name: string): Child =>
  approvals && h("p", { key: "approvals", class: name, "data-testid": IDS.approvals }, approvals);

/** In a panel, with more than one repo: which of them what is in it is about. */
export const repoOf = (says: string | undefined): Child =>
  says !== undefined && h("p", { key: "of", class: "repo-of", "data-testid": IDS.repoOf }, says);
