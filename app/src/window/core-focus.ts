// Keyboard focus and the shortcuts. A redraw may move or replace the element that had focus, so it
// is remembered by the test id and data the looks share, and found again after.
import { IDS, type Panel } from "./view.ts";

const FACTS = ["testid", "id", "ticket", "action"] as const;

/** A selector for the same control in any look, in any redraw. */
function selectorOf(element: Element | null): string | null {
  const data = (element as HTMLElement | null)?.dataset;
  if (!data?.testid) return null;
  return FACTS.filter((name) => data[name] !== undefined)
    .map((name) => `[data-${name}="${CSS.escape(data[name] as string)}"]`)
    .join("");
}

export const byTestId = (id: string, more = "") => `[data-testid="${id}"]${more}`;
/** The last message in Alfred's chat. */
export const LAST_SAID = byTestId(IDS.message, `:not(:has(~ ${byTestId(IDS.message)}))`);
export const SELECTED = byTestId(IDS.card, '[aria-current="true"]');

/** What opened each panel, which gets focus back when it closes. */
export const OPENER: Record<Panel, string> = {
  alfred: byTestId(IDS.input),
  results: byTestId(IDS.openResults),
  settings: byTestId(IDS.openSettings),
  log: byTestId(IDS.openLog),
  report: byTestId(IDS.openReport),
};

/** Where in its open panel focus goes when the control is gone: what is left of its entry, or close. */
function nearTo(element: Element): string[] {
  if (!element.closest(byTestId(IDS.panel))) return [];
  const entry = selectorOf(element.closest(byTestId(IDS.reportEntry)));
  return [...(entry ? [`${entry} button`] : []), byTestId(IDS.panelClose)];
}

/** The microphone's button takes no focus from the mouse, so the caret stays where the words will go. */
const onMicrophone = ({ target }: Event) =>
  (target as Element).closest(byTestId(IDS.dictate)) !== null;

export interface Focus {
  /**
   * Puts focus back where it was, if the redraw lost it. If that is gone, it stays in its panel while
   * that is open, else it goes to the selected card.
   */
  restore(): void;
  /** Moves focus to what `selector` finds, scrolled into view, now or once a redraw makes it. */
  to(selector: string): void;
}

/** Scrolls what `selector` finds into view, leaving focus where it is. */
export const reveal = (selector: string): void =>
  document.querySelector(selector)?.scrollIntoView({ block: "nearest", inline: "nearest" });

/** Scrolls what `selector` finds to the top of its scroller, however much came before it. */
export const toTop = (selector: string): void =>
  document.querySelector(selector)?.scrollIntoView({ block: "start" });

/**
 * Tells the styles how much taller the bar is than with one line, as `--bar-more`: what lies over the
 * bar moves up by that. Set from script, which the window's CSP allows, unlike a style attribute.
 */
export function measureBar(): void {
  const bar = document.querySelector<HTMLElement>(byTestId(IDS.bar));
  const { style } = document.documentElement;
  if (!bar?.offsetHeight || !style) return;
  const more = bar.offsetHeight - Number.parseFloat(getComputedStyle(bar).minHeight);
  style.setProperty("--bar-more", `${Math.max(0, more || 0)}px`);
}

export function keepFocus(): Focus {
  let wanted: string | null = null;
  let near: string[] = [];
  document.addEventListener("focusin", (event) => {
    wanted = selectorOf(event.target as Element);
    near = nearTo(event.target as Element);
  });
  // A click on nothing in particular lets go of focus on purpose.
  document.addEventListener("pointerdown", (event) => {
    if (!onMicrophone(event)) wanted = null;
  });
  document.addEventListener("mousedown", (event) => {
    if (onMicrophone(event)) event.preventDefault();
  });
  const focus = (selector: string) =>
    document.querySelector<HTMLElement>(selector)?.focus() ?? undefined;
  const restore = () => {
    if (!wanted || document.activeElement !== document.body) return;
    const found = document.querySelector(wanted);
    if (found?.matches(":disabled")) return; // busy: it gets focus back when that ends
    focus([wanted, ...near].find((one) => document.querySelector(one)) ?? SELECTED);
  };
  return {
    restore,
    to(selector) {
      wanted = selector;
      near = [];
      focus(selector);
      reveal(selector);
    },
  };
}

/** Whether a key pressed here is text or belongs to a control, never a shortcut. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(`input, textarea, select, [contenteditable], ${byTestId(IDS.panel)}`) !== null
  );
}

export type Shortcut = "j" | "k" | "a" | "s" | "z";

/** Calls `press` for J, K, A, S and Z, and `leave` for Escape anywhere. */
export function listenForKeys(press: (key: Shortcut) => void, leave: () => void): void {
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") return leave();
    const key = event.key.toLowerCase();
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || typing(event.target))
      return;
    if (/^[jkasz]$/.test(key)) press(key as Shortcut);
  });
}
