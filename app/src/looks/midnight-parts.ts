// Pieces the midnight look uses in more than one place.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type Option, type Panel } from "../window/view.ts";
import { icon } from "./midnight-art.ts";

/** A plain button; `on` null is left out by `h`. */
export const button = (
  id: string,
  name: string,
  press: () => void,
  more: Record<string, unknown>,
  ...children: Child[]
): VNode =>
  h(
    "button",
    { type: "button", "data-testid": id, class: name, onclick: press, ...more },
    ...children,
  );

/** One choice out of a few, side by side. */
export const segments = (
  id: string,
  label: string,
  options: Option[],
  pick: (id: string) => void,
): VNode =>
  h(
    "div",
    { class: "segments", role: "group", "aria-label": label },
    options.map((one) =>
      button(
        id,
        "segment",
        () => pick(one.id),
        { key: one.id, "data-id": one.id, "aria-pressed": String(one.on) },
        one.label,
      ),
    ),
  );

/** A labelled part of a ticket, a draft or its model. */
export const part = (label: string, ...children: Child[]): VNode =>
  h("section", { key: label, class: "part" }, h("h3", null, label), h("div", null, ...children));

/** What every panel is: a named dialog. `place` is where it sits: "sheet" or "page". */
export const dialog = (panel: Panel, label: string, place: string, ...children: Child[]): VNode =>
  h(
    "section",
    {
      ...{ key: panel, class: `${place} ${panel}`, role: "dialog", "aria-label": label },
      ...{ "data-testid": IDS.panel, "data-panel": panel },
    },
    ...children,
  );

export const closer = (panel: Panel, label: string, act: Act): VNode =>
  button(
    IDS.panelClose,
    "round",
    () => act({ do: "panel", panel: null }),
    { "aria-label": label, key: `close-${panel}` },
    icon("close"),
  );
