// Midnight's panels: results, the log and what the user missed lie on the dial; Alfred and Settings float over the bar.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type AlfredView,
  type DecisionsView,
  type DraftView,
  type Figure,
  IDS,
  type NamesView,
  type ReportPanelView,
  type ResultsView,
  type SettingsView,
  type View,
} from "../window/view.ts";
import { checklist, withTickets } from "./alfred-parts.ts";
import { autopilotSettings } from "./autopilot-parts.ts";
import { leftovers } from "./clean-up-parts.ts";
import { decisionBody } from "./decision-parts.ts";
import { icon } from "./midnight-art.ts";
import { button, closer, dialog, part, segments } from "./midnight-parts.ts";
import { modelRows } from "./model-rows.ts";
import { moreRepos, nameForm, outsider, todaysLimit } from "./name-form.ts";
import { approvalsLine, makeReport, repoOf, reportBody } from "./report-parts.ts";
import { askedParts } from "./wanted-part.ts";

/** A tick each for up to this many shipped tickets; more would be wallpaper. */
const TICKS = 24;

const figure = ({ id, label, value, compared }: Figure): VNode =>
  h(
    "div",
    { key: id, class: `figure ${id}`, "data-testid": IDS.figure, "data-id": id },
    h("p", { class: "value" }, value),
    h("div", null, h("p", null, label), compared !== null && h("p", { class: "quiet" }, compared)),
  );

const ticks = (figures: Figure[]): Child => {
  const shipped = Number(figures.find((one) => one.id === "shipped")?.value);
  if (!(shipped > 0 && shipped <= TICKS)) return null;
  return h(
    "div",
    { class: "ticks" },
    Array.from({ length: shipped }, () => icon("tick")),
  );
};

const results = (view: ResultsView, act: Act): VNode => {
  const { windows, figures, empty } = view;
  return dialog(
    "results",
    "Results",
    "page",
    h(
      "div",
      { class: "page-top" },
      h("h2", { class: "where" }, "Results"),
      segments(IDS.resultsWindow, "Results from", windows, (id) => {
        const window = (["7d", "30d", "all"] as const).find((one) => one === id);
        if (window) act({ do: "resultsWindow", window });
      }),
      closer("results", "Close results", act),
    ),
    h(
      "div",
      { class: "scroll" },
      repoOf(view.of),
      figures
        ? [
            ...figures.slice(0, 1).map(figure),
            ticks(figures),
            figures.slice(1).map(figure),
            approvalsLine(view, "approvals"),
          ]
        : h("p", { "data-testid": IDS.resultsEmpty, class: "goal" }, empty ?? "Loading…"),
    ),
  );
};

const log = ({ title, text }: { title: string; text: string }, act: Act): VNode =>
  dialog(
    "log",
    title,
    "page",
    h(
      "div",
      { class: "page-top" },
      h("h2", { class: "page-title" }, title),
      closer("log", "Close the log", act),
    ),
    // Newest last, and the CSS starts it there.
    h(
      "div",
      { class: "log-box", tabindex: "0", role: "region", "aria-label": "Log text" },
      h("pre", { "data-testid": IDS.logText }, text),
    ),
  );

const decisions = (view: DecisionsView, act: Act): VNode =>
  dialog(
    "decisions",
    view.title,
    "page",
    h(
      "div",
      { class: "page-top" },
      h("h2", { class: "page-title" }, view.title),
      closer("decisions", "Close the decision log", act),
    ),
    decisionBody(view),
  );

const report = (view: ReportPanelView, act: Act): VNode =>
  dialog(
    "report",
    "What you missed",
    "page",
    h(
      "div",
      { class: "page-top" },
      h("h2", { class: "page-title" }, "What you missed"),
      makeReport(view, act, "soft small"),
      closer("report", "Close what you missed", act),
    ),
    reportBody(view, act, "soft small"),
  );

const names = (view: NamesView, act: Act): VNode =>
  h(
    "section",
    { key: "names", class: "names", "aria-label": "Agents’ names" },
    h("p", null, "Agents’ names", h("small", null, "Each one gets a name as it starts work")),
    nameForm(view, act, { button: "soft small" }),
    view.error !== null &&
      h("p", { "data-testid": IDS.namesError, class: "wrong", role: "alert" }, view.error),
    h(
      "ul",
      null,
      view.list.map((name) =>
        h(
          "li",
          { key: name, class: "agent", "data-testid": IDS.name, "data-id": name },
          name,
          button(
            IDS.removeName,
            "drop",
            () => act({ do: "removeName", name }),
            { "data-id": name, "aria-label": `Remove ${name}` },
            icon("close"),
          ),
        ),
      ),
    ),
    !view.starting &&
      button(
        IDS.startingNames,
        "soft small",
        () => act({ do: "startingNames" }),
        {},
        "Put the starting names back",
      ),
  );

/** What the settings' one-line fields look like. */
const FIELD = { section: "names", hint: "quiet", error: "wrong", button: "soft small" };

const settings = (view: SettingsView, act: Act): VNode =>
  dialog(
    "settings",
    "Settings",
    "sheet",
    h(
      "div",
      { class: "sheet-top" },
      h("h2", null, "Settings"),
      closer("settings", "Close settings", act),
    ),
    h(
      "div",
      { class: "sheet-body" },
      repoOf(view.of),
      view.error !== null &&
        h("p", { "data-testid": IDS.settingsError, class: "wrong", role: "alert" }, view.error),
      h(
        "div",
        { class: "setting" },
        h("p", null, "Look"),
        segments(IDS.look, "Look", view.looks, (id) => {
          const look = (["arcade", "kitchen", "midnight"] as const).find((one) => one === id);
          if (look) act({ do: "setLook", look });
        }),
      ),
      autopilotSettings(view, act, "soft small"),
      view.toggles.map(({ id, label, hint, on, disabled }) => [
        button(
          IDS.toggle,
          "setting toggle",
          () => act({ do: "toggle", id }),
          {
            ...{ key: id, "data-id": id, role: "switch", "aria-checked": String(on), disabled },
            "aria-label": hint === null ? label : `${label}. ${hint}`,
          },
          h("span", null, label, h("small", null, hint ?? (on ? "On" : "Off"))),
          h("span", { class: "track" }, h("span", { class: "knob" })),
        ),
        todaysLimit(id, view.limit, act, FIELD),
      ]),
      modelRows(view.models, act, {
        ...{ section: "roles", hint: "covers", row: "role", note: "unusual" },
      }),
      h(
        "div",
        { class: "setting" },
        h("p", { class: "quiet" }, view.synced),
        button(
          IDS.sync,
          "soft small",
          () => act({ do: "syncNow" }),
          { disabled: view.syncing },
          view.syncing ? "Checking GitHub…" : "Check GitHub now",
        ),
      ),
      moreRepos("quiet"),
      outsider(view.outsider, act, FIELD),
      leftovers(view.leftovers, act, { button: "soft small", error: "wrong" }),
      names(view.names, act), // last: it grows with the list
    ),
  );

const draft = ({ id, title, goal, reasoning, done, ...asked }: DraftView): VNode =>
  h(
    "article",
    { key: id, class: "draft", "data-testid": IDS.draft },
    h("h3", { class: "draft-title" }, title),
    part("Goal", h("p", { class: "goal" }, goal)),
    part("Reasoning", h("p", { class: "prose" }, reasoning)),
    part(
      "Definition of done",
      h(
        "ul",
        { class: "done" },
        done.map((one) =>
          h(
            "li",
            { key: one.id },
            icon("ring"),
            h(
              "div",
              { class: "item" },
              h("p", null, one.text),
              one.check && h("p", { class: "check" }, one.check),
            ),
          ),
        ),
      ),
    ),
    ...askedParts(asked, part),
  );

/** What was said, Alfred's last line the largest. */
const talk = ({ messages }: AlfredView): VNode[] => {
  const last = messages.at(-1);
  return messages.map((one) => {
    const mine = one.from === "user";
    const size = mine ? "quiet" : one === last ? "asks" : "earlier";
    return h(
      "p",
      { key: one.id, class: `message ${size}`, "data-testid": IDS.message, "data-from": one.from },
      mine && "You said: ",
      one.text,
    );
  });
};

/** What he is doing, and what went wrong. */
const news = ({ phase, status, error, filed = [] }: AlfredView, act: Act): Child[] => [
  status !== null &&
    h(
      "div",
      { key: "status", class: "alfred-status" },
      (phase === "thinking" || phase === "filing") && icon("spin"),
      h("p", { "data-testid": IDS.alfredStatus }, withTickets(status, filed, act)),
    ),
  error !== null &&
    h("p", { key: "error", "data-testid": IDS.alfredError, class: "wrong", role: "alert" }, error),
];

const alfredFoot = (view: AlfredView, act: Act): Child =>
  (view.publicNote !== null || view.canCancel || view.canFile) &&
  h(
    "footer",
    { class: "sheet-foot" },
    h(
      "p",
      { "data-testid": view.publicNote === null ? null : IDS.publicNote, class: "quiet" },
      view.publicNote,
    ),
    view.canCancel &&
      button(IDS.cancel, "soft small", () => act({ do: "cancelAlfred" }), { key: "no" }, "Cancel"),
    view.canFile &&
      button(IDS.file, "go small", () => act({ do: "file" }), { key: "yes" }, view.fileLabel),
  );

const alfred = (view: AlfredView, act: Act): VNode => {
  return dialog(
    "alfred",
    "Alfred",
    "sheet",
    h(
      "div",
      { class: "sheet-top" },
      h("h2", null, "Alfred"),
      repoOf(view.about),
      closer("alfred", "Close Alfred", act),
    ),
    h(
      "div",
      // A long talk starts at its end; drafts start at the first one.
      { class: view.drafts.length ? "sheet-body" : "sheet-body tail", "aria-live": "polite" },
      h(
        "div",
        { class: "talk" },
        talk(view),
        view.drafts.map(draft),
        !view.drafts.length && news(view, act),
        view.choices.length > 0 &&
          h(
            "div",
            { key: "choices", class: "choices" },
            view.choices.map((choice) =>
              button(
                IDS.answer,
                "soft",
                () => act({ do: "answer", choice }),
                { key: choice },
                choice,
              ),
            ),
          ),
        checklist(view, act),
      ),
    ),
    // Long drafts would push it out of sight, so it stays under them.
    view.drafts.length > 0 &&
      h("div", { key: "news", class: "news", "aria-live": "polite" }, news(view, act)),
    alfredFoot(view, act),
  );
};

/** The panel that lies on the dial, in the ticket's place. */
export const page = (
  { panel, results: figures, log: text, report: missed, decisions: made }: View,
  act: Act,
): Child => {
  if (panel === "report") return report(missed, act);
  if (panel === "results") return results(figures, act);
  if (panel === "decisions" && made) return decisions(made, act);
  return panel === "log" && text !== null && log(text, act);
};

/** The panel that floats over the bar. */
export const sheet = (view: View, act: Act): Child => {
  if (view.panel === "settings") return settings(view.settings, act);
  return view.panel === "alfred" && alfred(view.alfred, act);
};
