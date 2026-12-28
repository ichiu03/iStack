// The page the window's repos share. Each repo has a core of its own (core.ts), with its own state and a
// bridge that asks about that repo only; one of them is on show, and only that one draws, moves the keyboard
// and answers keys. Which one that is, and the header's list of them: repos.ts.
import { OWN, type Which } from "../which.ts";
import { type Focus, keepFocus } from "./core-focus.ts";
import { type Shared, sharedState } from "./core-state.ts";
import { dropSecondClicks } from "./second-click.ts";
import type { Intent, View } from "./view.ts";

/** What a core has of the page. */
export interface Frame {
  readonly which: Which;
  /** Whether this repo is the one on show. */
  shown(): boolean;
  /** Something changed while it isn't: the one on show draws again, as it may show that too. */
  redraw(): void;
  readonly focus: Focus;
  /** What is the user's for every repo at once. */
  readonly shared: Shared;
  /** A setting was saved while it isn't on show, so the one that is asks for its own part of it again. */
  saved(): void;
  /** Reads what `shared` starts with, once, however many cores ask for it. */
  load(read: () => Promise<unknown>): Promise<unknown>;
  /** The view with what it has of the other repos. */
  around(view: View): View;
  /** Does an intent about the window rather than a repo; false for any other. */
  act(intent: Intent): boolean;
  /** Escape: closes the list of repos; false when it isn't open. */
  escape(): boolean;
  /** The engine won't have this repo, or not any more. */
  refused(why: string): void;
}

/** What all cores of one page have in common. */
export function page(root: Element): Pick<Frame, "focus" | "shared" | "load"> {
  let loading: Promise<unknown> | null = null;
  const [focus, shared] = [keepFocus(), sharedState()];
  const touch = () => {
    shared.touched = Date.now();
  };
  for (const by of ["pointermove", "wheel", "keydown"])
    root.addEventListener(by, touch, { capture: true, passive: true });
  dropSecondClicks(root);
  return {
    ...{ focus, shared },
    load(read) {
      loading ??= read();
      return loading;
    },
  };
}

/** A page with iStack's own repo and no other. */
export const alone = (root: Element): Frame => ({
  ...page(root),
  which: OWN,
  shown: () => true,
  redraw: () => {},
  saved: () => {},
  around: (view) => view,
  act: () => false,
  escape: () => false,
  refused: () => {},
});
