// The kitchen look's bar and the panels over it: Alfred, the results, a log, what the user
// missed and settings. Markup only.
import type { Look, ReportWindow } from "../../../engine/src/api.ts";
import type { Child, Props, VNode } from "../window/h.ts";
import { h } from "../window/h.ts";
import {
  type Act,
  type AlfredView,
  type DraftView,
  type Figure,
  IDS,
  type NamesView,
  type Panel,
  type ResultsView,
  type SettingsView,
  type View,
} from "../window/view.ts";
import { changing, checklist, field, filedNews, withTickets } from "./alfred-parts.ts";
import { autopilotSettings } from "./autopilot-parts.ts";
import { leftovers } from "./clean-up-parts.ts";
import { decisionBody } from "./decision-parts.ts";
import { art, button, choices, icon, moreRepos, part, repoOf } from "./kitchen-parts.ts";
import { modelRows } from "./model-rows.ts";
import { nameForm, outsider, todaysLimit } from "./name-form.ts";
import { approvalsLine, makeReport, openReport, reportBody } from "./report-parts.ts";
import { askedParts } from "./wanted-part.ts";

export function drawBar(view: View, act: Act): VNode {
  const { bar, alfred, panel } = view;
  const { placeholder, busy, canSend, dictate } = bar;
  return h(
    "form",
    {
      ...{ key: "bar", class: "k-bar", "data-testid": IDS.bar, "aria-label": "Talk to Alfred" },
      onsubmit: (event: Event) => {
        event.preventDefault();
        act({ do: "send" });
      },
    },
    alfred.phase === "idle" ? art("k-face") : drawAlfredButton(panel, act),
    changing(view, act, "k-changing", icon("close")),
    field(view, act, { "aria-label": placeholder }),
    h(
      "button",
      { type: "submit", class: "k-send", "data-testid": IDS.send, disabled: busy || !canSend },
      "Send",
    ),
    h(
      "button",
      {
        ...{ type: "button", class: "k-round", "data-testid": IDS.dictate },
        ...{ "aria-label": dictate.label, title: dictate.hint ?? dictate.label },
        onclick: () => act({ do: "dictate" }),
      },
      icon("microphone"),
    ),
    openReport(view, act, "k-round", icon("report")),
    h(
      "button",
      {
        ...{ type: "button", class: "k-round", "data-testid": IDS.openSettings },
        ...{ "aria-label": "Settings", title: "Settings" },
        "aria-expanded": String(panel === "settings"),
        onclick: () => act({ do: "panel", panel: "settings" }),
      },
      icon("settings"),
    ),
    filedNews(view, act, "k-filed"),
    dictate.hint !== null &&
      h("p", { "data-testid": IDS.dictateHint, class: "k-hint" }, dictate.hint),
  );
}

function drawAlfredButton(panel: Panel | null, act: Act): VNode {
  return h(
    "button",
    {
      ...{ key: "alfred", type: "button", class: "k-alfred-button", "data-testid": IDS.openAlfred },
      "aria-expanded": String(panel === "alfred"),
      onclick: () => act({ do: "panel", panel: "alfred" }),
    },
    art("k-face"),
    "Alfred",
  );
}

export function drawPanel(view: View, act: Act): Child {
  const { panel, results, settings, alfred, log } = view;
  if (panel === "alfred")
    return frame(panel, "Alfred", drawAlfred(alfred, act), act, repoOf(alfred.about));
  if (panel === "results") return frame(panel, "Results", drawResults(results, act), act);
  if (panel === "settings") return frame(panel, "Settings", drawSettings(settings, act), act);
  if (panel === "report") {
    const body = h("div", { class: "k-report" }, reportBody(view.report, act, "k-soft"));
    return frame(panel, "What you missed", body, act, makeReport(view.report, act, "k-soft"));
  }
  if (panel === "decisions" && view.decisions) {
    const body = h("div", { class: "k-report" }, decisionBody(view.decisions));
    return frame(panel, view.decisions.title, body, act);
  }
  if (panel === "log") return frame(panel, log?.title ?? "Log", drawLog(log), act);
  return null;
}

/** `more` stands in its head, before the close button. */
function frame(panel: Panel, title: string, body: Child, act: Act, more: Child = null): VNode {
  return h(
    "section",
    {
      ...{ key: panel, class: "k-panel", role: "dialog", "aria-label": title },
      ...{ "data-testid": IDS.panel, "data-panel": panel },
    },
    h(
      "header",
      { class: "k-panel-head" },
      h("h2", null, title),
      more,
      h(
        "button",
        {
          ...{ type: "button", class: "k-close", "data-testid": IDS.panelClose },
          ...{ "aria-label": `Close ${title}`, onclick: () => act({ do: "panel", panel: null }) },
        },
        icon("close"),
      ),
    ),
    body,
  );
}

function drawLog(log: View["log"]): VNode {
  // Laid out from the bottom, so it opens on its newest lines and stays there as it grows.
  return h(
    "div",
    { class: "k-log", tabindex: "0", role: "group", "aria-label": "Log" },
    h("pre", { "data-testid": IDS.logText }, log?.text),
  );
}

function drawAlfred(alfred: AlfredView, act: Act): Child[] {
  const { phase, messages, drafts } = alfred;
  return [
    art("k-alfred"),
    h(
      "div",
      {
        ...{ key: "talk", class: "k-talk", "data-phase": phase, tabindex: "0" },
        ...{ role: "group", "aria-label": "What you and Alfred said", "aria-live": "polite" },
      },
      h("div", { class: "k-talk-lines" }, messages.map(drawMessage), drafts.map(drawDraft)),
    ),
    drawAnswers(alfred, act),
  ];
}

function drawMessage({ id, from, text }: AlfredView["messages"][number]): VNode {
  return h(
    "p",
    { key: id, "data-testid": IDS.message, "data-from": from, class: "k-message" },
    from === "user" && h("span", null, "You said: "),
    text,
  );
}

/** Always in sight under the talk: what he is doing or what went wrong, and what the user can press. */
function drawAnswers(alfred: AlfredView, act: Act): VNode {
  const { phase, status, error, choices: answers, canFile, fileLabel, publicNote } = alfred;
  // Every one has a key: a refresh must never turn a focused Cancel into "File it".
  const line = (testid: string, text: Child, more: Props) =>
    text !== null && h("p", { key: testid, "data-testid": testid, ...more }, text);
  return h(
    "div",
    { key: "answers", class: "k-answers", "data-phase": phase },
    line(IDS.alfredStatus, status && withTickets(status, alfred.filed ?? [], act), {
      class: "k-alfred-status",
      role: "status",
    }),
    line(IDS.alfredError, error, { class: "k-error", role: "alert" }),
    line(IDS.publicNote, publicNote, { class: "k-public" }),
    answers.map((choice) =>
      button(IDS.answer, choice, () => act({ do: "answer", choice }), {
        ...{ key: `answer ${choice}`, class: "k-answer" },
      }),
    ),
    checklist(alfred, act),
    canFile &&
      button(IDS.file, fileLabel, () => act({ do: "file" }), { key: "file", class: "k-go" }),
    alfred.canCancel &&
      button(IDS.cancel, "Cancel", () => act({ do: "cancelAlfred" }), {
        ...{ key: "cancel", class: "k-soft" },
      }),
  );
}

function drawDraft({ id, title, goal, reasoning, done, ...asked }: DraftView): VNode {
  return h(
    "article",
    { key: id, "data-testid": IDS.draft, class: "k-draft" },
    h("h3", { class: "k-draft-title" }, title),
    part("Goal", h("p", { class: "k-goal" }, goal)),
    part("Reasoning", h("p", null, reasoning)),
    part(
      "Definition of done",
      h(
        "ul",
        { class: "k-draft-done" },
        done.map((item) =>
          h(
            "li",
            { key: item.id },
            item.text,
            item.check !== null && h("span", { class: "k-check" }, `Check: ${item.check}`),
          ),
        ),
      ),
    ),
    ...askedParts(asked, part),
  );
}

function drawResults(view: ResultsView, act: Act): Child[] {
  const { windows, figures, empty } = view;
  const show = (id: string) => act({ do: "resultsWindow", window: id as ReportWindow });
  return [
    choices(IDS.resultsWindow, "Which results", windows, show),
    repoOf(view.of),
    figures && h("dl", { key: "figures", class: "k-figures" }, figures.map(drawFigure)),
    approvalsLine(view, "k-approvals"),
    empty !== null && h("p", { "data-testid": IDS.resultsEmpty, class: "k-board-note" }, empty),
    !figures && empty === null && h("p", { class: "k-board-note" }, "Adding it up…"),
  ];
}

function drawFigure({ id, label, value, compared }: Figure): VNode {
  return h(
    "div",
    {
      ...{ key: id, class: "k-figure", "data-testid": IDS.figure, "data-id": id },
      "data-words": value.length > 9,
    },
    h("dt", null, label, compared !== null && h("span", { class: "k-compared" }, compared)),
    h("dd", null, value),
  );
}

/** What the settings' one-line fields look like. */
const FIELD = {
  ...{ section: "k-setting-block", hint: "k-check", error: "k-error" },
  ...{ form: "k-staff-add", button: "k-soft" },
};

function drawSettings(settings: SettingsView, act: Act): Child {
  const { looks, toggles, models, names, synced, syncing, error } = settings;
  const look = (id: string) => act({ do: "setLook", look: id as Look });
  return h(
    "div",
    { class: "k-settings" },
    repoOf(settings.of),
    error !== null &&
      h("p", { "data-testid": IDS.settingsError, class: "k-error", role: "alert" }, error),
    h(
      "div",
      { class: "k-setting-block" },
      h("h3", null, "Look"),
      choices(IDS.look, "Look", looks, look),
    ),
    autopilotSettings(settings, act, "k-soft"),
    toggles.map((toggle) => [
      drawToggle(toggle, act),
      todaysLimit(toggle.id, settings.limit, act, FIELD),
    ]),
    modelRows(models, act, {
      ...{
        section: "k-setting-block k-roles",
        hint: "k-check",
        row: "k-role",
        note: "k-unusual",
      },
    }),
    h(
      "div",
      { class: "k-setting" },
      h("span", { role: "status" }, synced),
      button(IDS.sync, syncing ? "Checking…" : "Check GitHub now", () => act({ do: "syncNow" }), {
        ...{ class: "k-soft", disabled: syncing },
      }),
    ),
    moreRepos("k-check"),
    outsider(settings.outsider, act, FIELD),
    leftovers(settings.leftovers, act, { button: "k-soft", error: "k-error" }),
    drawStaff(names, act), // last: it grows with the list
  );
}

/** The names the kitchen's staff go by. */
function drawStaff(view: NamesView, act: Act): VNode {
  const { list, starting, error } = view;
  const name = (one: string) =>
    h(
      "li",
      { key: one, "data-testid": IDS.name, "data-id": one },
      h("span", null, one),
      h(
        "button",
        {
          ...{ type: "button", "data-testid": IDS.removeName, "data-id": one },
          ...{ "aria-label": `Remove ${one}`, onclick: () => act({ do: "removeName", name: one }) },
        },
        icon("close"),
      ),
    );
  return h(
    "div",
    { key: "names", class: "k-setting-block" },
    h("h3", null, "Names for your agents"),
    nameForm(view, act, { form: "k-staff-add", button: "k-soft" }),
    error !== null &&
      h("p", { "data-testid": IDS.namesError, class: "k-error", role: "alert" }, error),
    h("ul", { class: "k-staff" }, list.map(name)),
    !starting &&
      button(IDS.startingNames, "Put the starting names back", () => act({ do: "startingNames" }), {
        class: "k-soft",
      }),
  );
}

function drawToggle(toggle: SettingsView["toggles"][number], act: Act): VNode {
  const { id, label, hint, on, disabled } = toggle;
  return h(
    "div",
    { key: id, class: "k-setting" },
    h(
      "span",
      null,
      h("strong", null, label),
      hint !== null && h("span", { class: "k-check" }, hint),
    ),
    h("button", {
      ...{ type: "button", role: "switch", class: "k-switch", "data-testid": IDS.toggle },
      ...{ "data-id": id, "aria-checked": String(on), "aria-label": label, disabled },
      onclick: () => act({ do: "toggle", id }),
    }),
  );
}
