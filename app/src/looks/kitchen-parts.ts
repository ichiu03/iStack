// The kitchen look's small parts, shared by its slips, panels and bar.
import { h, type Props, type VNode } from "../window/h.ts";
import type { Option } from "../window/view.ts";

export { moreRepos } from "./name-form.ts";
export { repoOf } from "./report-parts.ts";

/** Something to look at only: its picture is in the CSS. */
export const art = (name: string): VNode =>
  h("span", { key: name, class: name, "aria-hidden": "true" });

export const button = (testid: string, label: string, press: () => void, more: Props = {}): VNode =>
  h("button", { type: "button", "data-testid": testid, onclick: press, ...more }, label);

/** A row of buttons of which one is on. */
export function choices(
  testid: string,
  label: string,
  options: Option[],
  pick: (id: string) => void,
  disabled = false,
): VNode {
  return h(
    "div",
    { class: "k-options", role: "group", "aria-label": label },
    options.map(({ id, label: text, on }) =>
      button(testid, text, () => pick(id), {
        ...{ key: id, class: "k-option", "data-id": id, "aria-pressed": String(on), disabled },
      }),
    ),
  );
}

/** A line drawing in the button's own colour. */
export function icon(name: "close" | "microphone" | "report" | "settings" | "turn"): VNode {
  const lines = {
    close: "m6 6 12 12M18 6 6 18",
    microphone:
      "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3",
    report: "M5 3.5h14V21l-2.3-1.7L14.3 21 12 19.3 9.7 21l-2.4-1.7L5 21zM9 8.5h6M9 12.5h6",
    settings:
      "M4 7h9M19 7h1M4 17h1M11 17h9M13 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M5 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
    turn: "m5 9 7 7 7-7",
  };
  return h(
    "svg",
    { class: `k-icon k-icon-${name}`, viewBox: "0 0 24 24", "aria-hidden": "true" },
    h("path", { d: lines[name] }),
  );
}

/** The three things a ticket says, on the open slip and on Alfred's drafts. */
export const part = (heading: string, ...body: Parameters<typeof h>[2][]): VNode =>
  h("section", { key: heading, class: "k-part" }, h("h3", null, heading), body);
