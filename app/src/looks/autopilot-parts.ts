// Autopilot, the same in every look but for its buttons' class and the colours their CSS gives the
// `autopilot-` classes: in the header while it is on, and in the settings.
import { type Child, h } from "../window/h.ts";
import {
  type Act,
  type AutopilotAction,
  IDS,
  type SettingsView,
  type View,
} from "../window/view.ts";

const press = (act: Act, action: AutopilotAction, look: string, busy: boolean) => ({
  ...{ type: "button", class: look, disabled: busy, "data-action": action },
  onclick: () => act({ do: "autopilot", action }),
});

/** While it is on, always in sight: for which tickets, and the button that stops it. */
export const autopilotPill = ({ autopilot, panel }: View, act: Act): Child =>
  autopilot &&
  h(
    "div",
    { key: "autopilot", class: "autopilot-pill", "data-testid": IDS.autopilotPill },
    h(
      "button",
      {
        ...{ type: "button", class: "autopilot-says", title: autopilot.says },
        "aria-expanded": String(panel === "settings"),
        onclick: () => act({ do: "panel", panel: "settings" }),
      },
      h("span", { role: "status" }, autopilot.text),
    ),
    h(
      "button",
      {
        ...press(act, "off", "autopilot-off", autopilot.busy),
        ...{ "data-testid": IDS.autopilotOff, "aria-label": "Turn autopilot off" },
      },
      "Turn off",
    ),
  );

/** In the settings: what it would do or does, for each ticket, and the buttons. */
export const autopilotSettings = ({ autopilot }: SettingsView, act: Act, look: string): Child =>
  autopilot &&
  h(
    "section",
    {
      ...{ key: "autopilot", class: "autopilot", "aria-label": "Autopilot" },
      ...{ "data-testid": IDS.autopilot, "data-on": String(autopilot.on) },
    },
    h("h3", null, autopilot.on ? "Autopilot is on" : "Autopilot"),
    h("p", { "data-testid": IDS.autopilotSays }, autopilot.says),
    autopilot.tickets.length > 0 &&
      h(
        "ul",
        { key: "tickets" },
        autopilot.tickets.map(({ id, title, text }) =>
          h(
            "li",
            { key: id, "data-testid": IDS.autopilotTicket, "data-id": id },
            h("b", null, `${id} ${title}`),
            h("span", { class: "autopilot-note" }, text),
          ),
        ),
      ),
    autopilot.notes.map((note, i) => h("p", { key: `n${i}`, class: "autopilot-note" }, note)),
    autopilot.error !== null &&
      h(
        "p",
        {
          ...{ key: "error", class: "autopilot-error", role: "alert" },
          "data-testid": IDS.autopilotError,
        },
        autopilot.error,
      ),
    h(
      "div",
      { key: "buttons", class: "autopilot-buttons" },
      autopilot.buttons.map(({ action, label, main }) =>
        h(
          "button",
          {
            ...press(act, action, main ? `${look} autopilot-main` : look, autopilot.busy),
            ...{ key: action, "data-testid": IDS.autopilotAction },
          },
          label,
        ),
      ),
    ),
  );
