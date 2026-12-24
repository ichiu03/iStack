// What iStack left on this Mac: the parts every look shares, the question about a copy on its ticket and
// the settings' list of leftovers. Each look's CSS colours the `left-` classes here; their layout is in
// base.css.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type LeftoversView, type TicketView } from "../window/view.ts";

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

const leftover = (one: LeftoversView["items"][number], busy: boolean, act: Act): VNode => {
  const { id, text, size, path, note, tick } = one;
  const name = h("span", null, text, h("small", { class: "left-path" }, path));
  return h(
    "li",
    { key: id, "data-testid": IDS.leftover, "data-id": id },
    tick === null
      ? name
      : h(
          "label",
          null,
          h("input", {
            ...{ type: "checkbox", "data-testid": IDS.leftoverTick, "data-id": id },
            ...{ checked: tick, disabled: busy, onchange: () => act({ do: "tickLeftover", id }) },
          }),
          name,
        ),
    h("span", { class: "left-size" }, size),
    note !== null && h("small", { class: "left-note" }, note),
  );
};

/** In the settings; `button` is the class of its buttons and `error` of what went wrong. */
export function leftovers(
  view: LeftoversView,
  act: Act,
  { button, error }: { button: string; error: string },
): VNode {
  const { busy, said, summary, items, simulators, findLabel, cleanLabel } = view;
  const news =
    busy ?? ([said, summary].filter(Boolean).join(" ") || "What iStack left on this Mac");
  const press = (id: string, label: string, intent: "findLeftovers" | "cleanLeftovers") =>
    h(
      "button",
      {
        ...{ key: id, type: "button", class: button, "data-testid": id, disabled: busy !== null },
        onclick: () => act({ do: intent }),
      },
      label,
    );
  return h(
    "section",
    { key: "leftovers", class: "left-all", "aria-label": "Old leftovers" },
    h("p", { role: "status", "data-testid": IDS.leftoversSaid }, news),
    view.error !== null &&
      h("p", { class: error, role: "alert", "data-testid": IDS.leftoversError }, view.error),
    items.length > 0 &&
      h(
        "ul",
        { class: "left-list" },
        items.map((one) => leftover(one, busy !== null, act)),
      ),
    h(
      "div",
      { class: "left-buttons" },
      cleanLabel !== null && press(IDS.cleanLeftovers, cleanLabel, "cleanLeftovers"),
      press(IDS.findLeftovers, findLabel, "findLeftovers"),
    ),
    simulators.length > 0 &&
      h(
        "details",
        { "data-testid": IDS.simulators },
        h("summary", null, "Simulators on this Mac. iStack never deletes these: Xcode does"),
        h(
          "ul",
          null,
          simulators.map((one) => h("li", { key: one }, one)),
        ),
      ),
  );
}
