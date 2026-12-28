// Arcade's bar and its five panels. The results, the log and the report of what the user missed take
// the board's place; Alfred and the settings stand on the bar. Pure markup, as in arcade.ts.
import type { Look, ReportWindow } from "../../../engine/src/api.ts";
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type AlfredView,
  type DecisionsView,
  type DraftView,
  type Figure,
  IDS,
  type Intent,
  type NamesView,
  type Option,
  type Panel,
  type ResultsView,
  type SettingsView,
  type View,
} from "../window/view.ts";
import { changing, checklist, field, filedNews, withTickets } from "./alfred-parts.ts";
import { alfredFace, box, icon } from "./arcade-art.ts";
import { autopilotSettings } from "./autopilot-parts.ts";
import { leftovers } from "./clean-up-parts.ts";
import { decisionBody } from "./decision-parts.ts";
import { modelRows } from "./model-rows.ts";
import { moreRepos, nameForm, outsider, todaysLimit } from "./name-form.ts";
import { approvalsLine, makeReport, openReport, repoOf, reportBody } from "./report-parts.ts";
import { askedParts } from "./wanted-part.ts";

export const press = (act: Act, intent: Intent) => ({ type: "button", onclick: () => act(intent) });

/** A row of buttons of which one is on; nothing when there is nothing to choose. */
export function options(
  label: string,
  testid: string,
  all: Option[],
  busy: boolean,
  pick: (id: string) => void,
): VNode | null {
  if (!all.length) return null;
  return h(
    "div",
    { key: label, class: "arc-options", role: "group", "aria-label": label },
    h("span", { class: "arc-options-label" }, label),
    all.map(({ id, label, on }) =>
      h(
        "button",
        {
          key: id,
          type: "button",
          class: "arc-option",
          disabled: busy,
          "data-testid": testid,
          "data-id": id,
          "aria-pressed": String(on),
          onclick: () => pick(id),
        },
        label,
      ),
    ),
  );
}

/** One titled part of a ticket, or of a draft of one. */
export const section = (title: string, className: string, ...content: VNode[]): VNode =>
  h("section", { key: title, class: className }, h("h3", null, title), content);

/** How a done item is to be checked, right after its text. */
export const howChecked = (check: string | null): Child =>
  check && [" ", h("span", { class: "arc-check" }, `Check: ${check}`)];

export function panel(view: View, act: Act): VNode | null {
  switch (view.panel) {
    case "results":
      return results(view.results, view.ticket?.number, act);
    case "log":
      return log(view.log, act);
    case "decisions":
      return view.decisions ? decisions(view.decisions, act) : null;
    case "report":
      return report(view.report, act);
    case "settings":
      return settings(view.settings, act);
    case "alfred":
      return alfred(view.alfred, act);
    default:
      return null;
  }
}

const dialog = (id: Panel, label: string, ...content: (VNode | null | false)[]): VNode =>
  h(
    "section",
    {
      key: `panel-${id}`,
      class: `arc-panel arc-panel-${id}`,
      role: "dialog",
      "aria-label": label,
      "data-testid": IDS.panel,
      "data-panel": id,
    },
    content,
  );

const closeButton = (act: Act, label: string): VNode =>
  h(
    "button",
    {
      ...press(act, { do: "panel", panel: null }),
      class: "arc-close",
      "aria-label": label,
      "data-testid": IDS.panelClose,
    },
    icon("close"),
  );

const panelHead = (title: string, ...right: (VNode | null)[]): VNode =>
  h("header", { class: "arc-panel-head" }, h("h2", { class: "arc-title" }, title), right);

function results(view: ResultsView, ticket: string | undefined, act: Act): VNode {
  return dialog(
    "results",
    "Results",
    panelHead(
      "Results",
      options("Period", IDS.resultsWindow, view.windows, false, (id) =>
        act({ do: "resultsWindow", window: id as ReportWindow }),
      ),
      h(
        "button",
        {
          ...press(act, { do: "panel", panel: null }),
          class: "arc-button",
          "data-testid": IDS.panelClose,
        },
        ticket ? `Back to ticket ${ticket}` : "Close results",
      ),
    ),
    h(
      "div",
      { class: "arc-panel-body" },
      repoOf(view.of),
      view.figures
        ? h(
            "div",
            { class: "arc-figures" },
            view.figures.map(figure),
            approvalsLine(view, "arc-approvals"),
          )
        : h(
            "p",
            { class: "arc-results-empty", "data-testid": IDS.resultsEmpty },
            view.empty ?? "Counting the coins…",
          ),
    ),
  );
}

const figure = ({ id, label, value, compared }: Figure): VNode =>
  h(
    "div",
    { key: id, class: `arc-figure arc-figure-${id}`, "data-testid": IDS.figure, "data-id": id },
    h("p", { class: "arc-value" }, value),
    h("p", { class: "arc-label" }, label),
    compared && h("p", { class: "arc-compared" }, compared),
  );

const log = (view: View["log"], act: Act): VNode =>
  dialog(
    "log",
    view?.title ?? "Log",
    panelHead(view?.title ?? "Log", closeButton(act, "Close the log")),
    // The rows run bottom up, so it opens at the newest line and stays there as more come.
    h(
      "div",
      { class: "arc-screen", tabindex: "0", role: "group", "aria-label": "Log text" },
      h("pre", { "data-testid": IDS.logText }, view?.text ?? "Loading the log…"),
    ),
  );

const decisions = (view: DecisionsView, act: Act): VNode =>
  dialog(
    "decisions",
    view.title,
    panelHead(view.title, closeButton(act, "Close the decision log")),
    h("div", { class: "arc-report" }, decisionBody(view)),
  );

const report = (view: View["report"], act: Act): VNode =>
  dialog(
    "report",
    "What you missed",
    panelHead(
      "What you missed",
      makeReport(view, act, "arc-button arc-small"),
      closeButton(act, "Close what you missed"),
    ),
    h("div", { class: "arc-report" }, reportBody(view, act, "arc-button arc-small")),
  );

/** What the settings' one-line fields look like. */
const FIELD = {
  ...{ section: "arc-crew", hint: "arc-hint", error: "arc-error" },
  ...{ input: "arc-field", button: "arc-button arc-small" },
};

function settings(view: SettingsView, act: Act): VNode {
  return dialog(
    "settings",
    "Settings",
    panelHead("Settings", closeButton(act, "Close settings")),
    h(
      "div",
      { class: "arc-panel-body" },
      repoOf(view.of),
      view.error &&
        h("p", { class: "arc-error", role: "alert", "data-testid": IDS.settingsError }, view.error),
      options("Look", IDS.look, view.looks, false, (id) =>
        act({ do: "setLook", look: id as Look }),
      ),
      autopilotSettings(view, act, "arc-button arc-small"),
      view.toggles.map((toggle) => [
        switchRow(toggle, act),
        todaysLimit(toggle.id, view.limit, act, FIELD),
      ]),
      modelRows(view.models, act, {
        ...{ section: "arc-roles", hint: "arc-hint", row: "arc-role", note: "arc-unusual" },
      }),
      h(
        "div",
        { class: "arc-row" },
        h("p", { class: "arc-hint" }, view.synced),
        h(
          "button",
          {
            ...press(act, { do: "syncNow" }),
            class: "arc-button arc-small",
            disabled: view.syncing,
            "data-testid": IDS.sync,
          },
          view.syncing ? "Checking GitHub…" : "Check GitHub now",
        ),
      ),
      moreRepos("arc-hint"),
      outsider(view.outsider, act, FIELD),
      leftovers(view.leftovers, act, { button: "arc-button arc-small", error: "arc-error" }),
      crew(view.names, act), // last: it grows with the list
    ),
  );
}

/** The name tags agents are handed as they start work. */
const crew = (view: NamesView, act: Act): VNode =>
  h(
    "section",
    { key: "names", class: "arc-crew", "aria-label": "Agents’ name tags" },
    h("p", null, h("b", null, "Name tags"), h("span", { class: "arc-hint" }, "For your agents")),
    nameForm(view, act, { input: "arc-field", button: "arc-button arc-small" }),
    view.error &&
      h("p", { class: "arc-error", role: "alert", "data-testid": IDS.namesError }, view.error),
    h(
      "ul",
      { class: "arc-tags" },
      view.list.map((name) =>
        h(
          "li",
          { key: name, class: "arc-name", "data-testid": IDS.name, "data-id": name },
          name,
          h(
            "button",
            {
              ...press(act, { do: "removeName", name }),
              class: "arc-unpin",
              "aria-label": `Remove ${name}`,
              "data-testid": IDS.removeName,
              "data-id": name,
            },
            icon("close"),
          ),
        ),
      ),
    ),
    !view.starting &&
      h(
        "button",
        {
          ...press(act, { do: "startingNames" }),
          class: "arc-button arc-small",
          "data-testid": IDS.startingNames,
        },
        "Put the starting names back",
      ),
  );

const switchRow = (
  { id, label, hint, on, disabled }: SettingsView["toggles"][number],
  act: Act,
): VNode =>
  h(
    "div",
    { key: id, class: "arc-row" },
    h("p", null, h("b", null, label), hint && h("span", { class: "arc-hint" }, hint)),
    h(
      "button",
      {
        ...press(act, { do: "toggle", id }),
        class: "arc-switch",
        role: "switch",
        disabled,
        "aria-checked": String(on),
        "aria-label": label,
        "data-testid": IDS.toggle,
        "data-id": id,
      },
      h("span", { class: "arc-track" }, h("span", { class: "arc-knob" })),
    ),
  );

function alfred(view: AlfredView, act: Act): VNode {
  const under = view.drafts.length > 0 && (view.status || view.error);
  return dialog(
    "alfred",
    "Alfred",
    h(
      "div",
      { class: "arc-frame" },
      alfredFace(view.phase === "thinking" ? "arc-portrait arc-bob" : "arc-portrait"),
    ),
    h(
      "div",
      { class: "arc-chat" },
      repoOf(view.about),
      talk(view, act),
      // Under the drafts, which would push it out of sight.
      under && h("div", { key: "news", class: "arc-lines" }, news(view, act)),
      alfredFoot(view, act),
    ),
    closeButton(act, "Close Alfred"),
  );
}

/** What was said, then the drafts: one scroller. */
function talk(view: AlfredView, act: Act): VNode {
  const { messages, status, choices, drafts } = view;
  return h(
    "div",
    { class: "arc-talk" },
    h(
      "div",
      { class: "arc-lines" },
      !messages.length &&
        !status &&
        h("p", { class: "arc-said" }, "Tell me what you want, in your own words."),
      messages.map(({ id, from, text }) =>
        h(
          "p",
          {
            key: id,
            class: from === "user" ? "arc-asked" : "arc-said",
            "data-testid": IDS.message,
            "data-from": from,
          },
          from === "user" ? `You: ${text}` : text,
        ),
      ),
      !drafts.length && news(view, act),
      choices.length > 0 &&
        h(
          "div",
          { key: "choices", class: "arc-choices" },
          choices.map((choice) =>
            h(
              "button",
              {
                ...press(act, { do: "answer", choice }),
                key: choice,
                class: "arc-choice",
                "data-testid": IDS.answer,
              },
              choice,
            ),
          ),
        ),
      checklist(view, act),
    ),
    drafts.map(draftCard),
  );
}

/** What he is doing, and what went wrong. */
const news = ({ status, error, filed = [] }: AlfredView, act: Act): Child[] => [
  status &&
    h(
      "p",
      { key: "status", class: "arc-said", role: "status", "data-testid": IDS.alfredStatus },
      withTickets(status, filed, act),
    ),
  error &&
    h(
      "p",
      { key: "error", class: "arc-error", role: "alert", "data-testid": IDS.alfredError },
      error,
    ),
];

const draftCard = ({ id, title, goal, reasoning, done, ...asked }: DraftView): VNode =>
  h(
    "article",
    { key: id, class: "arc-draft", "data-testid": IDS.draft },
    h("h2", null, title),
    section("Goal", "arc-goal", h("p", null, goal)),
    section("Reasoning", "arc-reasoning", h("p", null, reasoning)),
    section(
      "Definition of done",
      "arc-done",
      h(
        "ul",
        null,
        done.map((item) =>
          h(
            "li",
            { key: item.id, class: "arc-item" },
            box("none"),
            h("p", null, item.text, howChecked(item.check)),
          ),
        ),
      ),
    ),
    ...askedParts(asked, (title, body) => section(title, "arc-tests", body)),
  );

function alfredFoot(view: AlfredView, act: Act): VNode | null {
  const { canFile, canCancel, publicNote, fileLabel } = view;
  if (!canFile && !canCancel && !publicNote) return null;
  return h(
    "footer",
    { class: "arc-chat-foot" },
    publicNote && h("p", { class: "arc-hint", "data-testid": IDS.publicNote }, publicNote),
    canCancel &&
      h(
        "button",
        {
          ...press(act, { do: "cancelAlfred" }),
          class: "arc-button arc-small",
          "data-testid": IDS.cancel,
        },
        "Cancel",
      ),
    canFile &&
      h(
        "button",
        { ...press(act, { do: "file" }), class: "arc-button arc-main", "data-testid": IDS.file },
        fileLabel,
      ),
  );
}

export function bar(all: View, act: Act): VNode {
  const {
    bar: view,
    alfred: { phase, status },
    panel: open,
  } = all;
  const { hint, label } = view.dictate;
  return h(
    "form",
    {
      class: "arc-bar",
      "data-testid": IDS.bar,
      onsubmit: (event: Event) => {
        event.preventDefault();
        act({ do: "send" });
      },
    },
    phase !== "idle" &&
      h(
        "button",
        {
          ...press(act, { do: "panel", panel: "alfred" }),
          key: "alfred",
          class: "arc-round",
          title: status,
          "aria-label": status ? `Alfred: ${status}` : "Alfred",
          "aria-expanded": String(open === "alfred"),
          "data-testid": IDS.openAlfred,
        },
        alfredFace(
          phase === "thinking" || phase === "filing" ? "arc-head-shot arc-bob" : "arc-head-shot",
        ),
      ),
    changing(all, act, "arc-changing", icon("close")),
    filedNews(all, act, "arc-filed"),
    field(all, act, {
      class: "arc-input",
      "aria-label": "Message to Alfred",
      "aria-describedby": hint ? "arc-dictate-hint" : null,
    }),
    hint &&
      h(
        "span",
        {
          key: "hint",
          id: "arc-dictate-hint",
          class: "arc-dictate-hint",
          "data-testid": IDS.dictateHint,
        },
        hint,
      ),
    h(
      "button",
      {
        key: "send",
        type: "submit",
        class: "arc-send",
        disabled: !view.canSend,
        "data-testid": IDS.send,
      },
      "Send",
    ),
    h(
      "button",
      {
        ...press(act, { do: "dictate" }),
        key: "dictate",
        class: "arc-round",
        title: hint ?? label,
        "aria-label": label,
        "data-testid": IDS.dictate,
      },
      icon("microphone"),
    ),
    openReport(all, act, "arc-round", icon("report")),
    h(
      "button",
      {
        ...press(act, { do: "panel", panel: "settings" }),
        key: "settings",
        class: "arc-round",
        title: "Settings",
        "aria-label": "Settings",
        "aria-expanded": String(open === "settings"),
        "data-testid": IDS.openSettings,
      },
      icon("settings"),
    ),
  );
}
