// The question on a ticket about a copy that holds work which is nowhere else, for every look. Each look's
// CSS colours the `left-` classes here; their layout is in base.css.
import { type Child, h } from "../window/h.ts";
import { type Act, IDS, type TicketView } from "../window/view.ts";

/** Whether a part of a ticket's page, by its key, is one of these: they go with why it needs the user. */
export const isCopyNote = (key: string | null) => /^(?:copy-|not-deleted$)/.test(key ?? "");

/** On a ticket; `note` is the class of what waits for the user in this look, `button` of its buttons. */
export const copyNotes = (
  { copies = [], notDeleted, busy }: TicketView,
  act: Act,
  { note, button }: { note: string; button: string },
): Child[] => [
  ...copies.map(({ attempt, text, path, buttons }) =>
    h(
      "div",
      {
        key: `copy-${attempt ?? "saved"}`,
        class: `${note} left-copy`,
        "data-testid": IDS.copy,
        "data-id": attempt ?? "saved",
      },
      h("p", null, text, path !== null && h("small", { class: "left-path" }, path)),
      buttons.length > 0 &&
        h(
          "div",
          { class: "left-buttons" },
          buttons.map(({ choice, label }) =>
            h(
              "button",
              {
                ...{ key: choice, type: "button", class: button, disabled: busy },
                ...{ "data-testid": IDS.copyChoice, "data-id": choice },
                onclick: () => act({ do: "copy", attempt, choice }),
              },
              label,
            ),
          ),
        ),
    ),
  ),
  notDeleted &&
    h(
      "div",
      { key: "not-deleted", class: `${note} left-copy` },
      h("p", { "data-testid": IDS.notDeleted }, notDeleted),
    ),
];
