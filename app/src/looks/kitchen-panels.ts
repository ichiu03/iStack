// The kitchen look's bar and the panels over it: Alfred, the results, a log and settings. Markup only.
import type { Effort, Look, ReportWindow } from "../../../engine/src/api.ts";
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type AlfredView,
  type DraftView,
  type Figure,
  IDS,
  type Panel,
  type ResultsView,
  type SettingsView,
  type View,
} from "../window/view.ts";
import { art, button, choices, icon, part } from "./kitchen-parts.ts";

export function drawBar({ bar, alfred, panel }: View, act: Act): VNode {
  const { text, placeholder, busy, canSend, dictate } = bar;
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
    h("input", {
      ...{ key: "input", type: "text", autocomplete: "off", "data-testid": IDS.input },
      ...{ placeholder, "aria-label": placeholder, value: text },
      oninput: (event: Event) =>
        act({ do: "type", text: (event.target as HTMLInputElement).value }),
    }),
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
  if (panel === "alfred") return frame(panel, "Alfred", drawAlfred(alfred, act), act);
  if (panel === "results") return frame(panel, "Results", drawResults(results, act), act);
  if (panel === "settings") return frame(panel, "Settings", drawSettings(settings, act), act);
  if (panel === "log") return frame(panel, log?.title ?? "Log", drawLog(log), act);
  return null;
}

function frame(panel: Panel, title: string, body: Child, act: Act): VNode {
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
  const { phase, status, messages, drafts, error } = alfred;
  const last = messages.at(-1);
  // His newest words lead; what came before them goes above, or under the drafts to read first.
  const said = last?.from === "alfred" ? last : null;
  const before = (said ? messages.slice(0, -1) : messages).map(drawMessage);
  return [
    art("k-alfred"),
    h(
      "div",
      {
        ...{ key: "talk", class: "k-talk", "data-phase": phase, tabindex: "0" },
        ...{ role: "group", "aria-label": "What you and Alfred said", "aria-live": "polite" },
      },
      h(
        "div",
        { class: "k-talk-lines" },
        drafts.length === 0 && before,
        said && drawMessage(said),
        drafts.map(drawDraft),
        drafts.length > 0 && before,
        status !== null &&
          h(
            "p",
            { "data-testid": IDS.alfredStatus, class: "k-alfred-status", role: "status" },
            status,
          ),
        error !== null &&
          h("p", { "data-testid": IDS.alfredError, class: "k-error", role: "alert" }, error),
      ),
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

/** What the user can press: an answer, filing the drafts, or stopping him. */
function drawAnswers(alfred: AlfredView, act: Act): Child {
  const { choices: answers, canFile, fileLabel, publicNote, canCancel } = alfred;
  if (!answers.length && !canFile && !canCancel && publicNote === null) return null;
  return h(
    "div",
    { key: "answers", class: "k-answers" },
    publicNote !== null && h("p", { "data-testid": IDS.publicNote, class: "k-public" }, publicNote),
    answers.map((choice) =>
      button(IDS.answer, choice, () => act({ do: "answer", choice }), {
        ...{ key: `answer ${choice}`, class: "k-answer" },
      }),
    ),
    canFile && button(IDS.file, fileLabel, () => act({ do: "file" }), { class: "k-go" }),
    canCancel &&
      button(IDS.cancel, "Cancel", () => act({ do: "cancelAlfred" }), { class: "k-soft k-cancel" }),
  );
}

function drawDraft({ id, title, goal, reasoning, done }: DraftView): VNode {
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
            item.check !== null && h("span", { class: "k-check" }, `Checked by: ${item.check}`),
          ),
        ),
      ),
    ),
  );
}

function drawResults({ windows, figures, empty }: ResultsView, act: Act): Child[] {
  const show = (id: string) => act({ do: "resultsWindow", window: id as ReportWindow });
  return [
    choices(IDS.resultsWindow, "Which results", windows, show),
    figures && h("dl", { key: "figures", class: "k-figures" }, figures.map(drawFigure)),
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

function drawSettings(settings: SettingsView, act: Act): Child {
  const { looks, toggles, efforts, synced, syncing, error } = settings;
  const look = (id: string) => act({ do: "setLook", look: id as Look });
  const effort = (id: string) => act({ do: "defaultEffort", effort: id as Effort });
  return h(
    "div",
    { class: "k-settings" },
    error !== null &&
      h("p", { "data-testid": IDS.settingsError, class: "k-error", role: "alert" }, error),
    h(
      "div",
      { class: "k-setting-block" },
      h("h3", null, "Look"),
      choices(IDS.look, "Look", looks, look),
    ),
    toggles.map((toggle) => drawToggle(toggle, act)),
    h(
      "div",
      { class: "k-setting-block" },
      h("h3", null, "Usual effort"),
      choices(IDS.defaultEffort, "Usual effort", efforts, effort),
    ),
    h(
      "div",
      { class: "k-setting" },
      h("span", { role: "status" }, synced),
      button(IDS.sync, syncing ? "Checking…" : "Check GitHub now", () => act({ do: "syncNow" }), {
        ...{ class: "k-soft", disabled: syncing },
      }),
    ),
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
