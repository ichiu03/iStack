// A look's markup for a view, for tests without a browser: found by test id, read and pressed.
import { looks } from "../app/src/looks/index.ts";
import type { VNode } from "../app/src/window/h.ts";
import type { Intent, View } from "../app/src/window/view.ts";

/** All the text in it. */
export const words = (node: VNode | string): string =>
  typeof node === "string" ? node : node.children.map(words).join("");

function* walk(node: VNode): Generator<VNode> {
  yield node;
  for (const child of node.children) if (typeof child !== "string") yield* walk(child);
}

/** `view` in its own look. */
export function drawView(view: View) {
  let acts: Intent[] = [];
  const all = [...walk(looks[view.look].render(view, (intent) => void acts.push(intent)))];
  return {
    /** Every element, in the order of the page. */
    all,
    by: (id: string) => all.filter((node) => node.props["data-testid"] === id),
    /** Clicks it, and answers what that asked for. */
    press(node: VNode | undefined): Intent[] {
      acts = [];
      (node?.props as { onclick(): void } | undefined)?.onclick();
      return acts;
    },
  };
}
