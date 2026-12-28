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
  decisions: byTestId(IDS.openDecisions),
  report: byTestId(IDS.openReport),
};

/**
 * Where focus goes when the control is gone: in its open panel, what is left of its entry, or close; in
 * what the calls saved, that as a whole.
 */
function nearTo(element: Element): string[] {
  // Never a card, where the rest of a sentence would press A or S, nor another question's field.
  if (element.closest(byTestId(IDS.call))) return [byTestId(IDS.call), byTestId(IDS.input)];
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
  /** Answers a `to` for later, which leaves the keyboard alone once the user has turned to something else. */
  later(): (selector: string) => void;
  /** The keyboard is on nothing from now on, and no redraw puts it back. */
  drop(): void;
}

/** Scrolls what `selector` finds into view, leaving focus where it is. */
export const reveal = (selector: string): void =>
  document.querySelector(selector)?.scrollIntoView({ block: "nearest", inline: "nearest" });

/** Scrolls what `selector` finds to the top of its scroller, however much came before it. */
export const toTop = (selector: string): void =>
  document.querySelector(selector)?.scrollIntoView({ block: "start" });

/** The mouse button is down. */
let pressing = false;
/** Where the field was scrolled to when the bar became one line tall, and its caret then. */
let left = { caret: 0, top: 0 };

/**
 * The bar is as tall as its words only with the keyboard in it, else one line (`data-short-bar`), so it
 * covers nothing the user turns to. That waits while the mouse button is down: what the user presses
 * must not move before the click.
 */
function shorten(bar: HTMLElement): void {
  const page = document.documentElement;
  const field = bar.querySelector<HTMLTextAreaElement>(byTestId(IDS.input));
  const short = !bar.contains(document.activeElement);
  if (pressing || !field || short === page.hasAttribute("data-short-bar")) return;
  if (short) left = { caret: field.selectionStart, top: field.scrollTop };
  page.toggleAttribute("data-short-bar", short);
  if (!short && field.selectionStart === left.caret) field.scrollTop = left.top;
}

/**
 * Fits the bar to its words, and tells the styles how much taller it is than with one line, as
 * `--bar-more`: what lies over or beside the bar ends that much higher. Set from script, which the
 * window's CSP allows, unlike a style attribute.
 */
function fitBar(): void {
  const bar = document.querySelector<HTMLElement>(byTestId(IDS.bar));
  if (!bar?.offsetHeight) return;
  shorten(bar);
  const { style } = document.documentElement;
  const more = bar.offsetHeight - Number.parseFloat(getComputedStyle(bar).minHeight);
  style.setProperty("--bar-more", `${Math.max(0, more || 0)}px`);
}

/**
 * Tells the styles how tall what a call saved would be with all of it on show, as `--call`: a look can
 * give the tickets the room that it leaves. It stays as it is while the user is in it, so that nothing
 * moves under what they type, and while a button is pressed.
 */
function fitCall(): void {
  const call = document.querySelector<HTMLElement>(byTestId(IDS.call));
  if (!call?.offsetHeight || pressing || call.contains(document.activeElement)) return;
  const body = call.querySelector(".call-body");
  const last = body?.lastElementChild;
  if (!body || !last) return;
  const end = last.getBoundingClientRect().bottom - body.getBoundingClientRect().top;
  const text = end + body.scrollTop + Number.parseFloat(getComputedStyle(body).paddingBottom);
  const tall = Math.ceil(call.offsetHeight - body.clientHeight + text);
  document.documentElement.style.setProperty("--call", `${tall}px`);
}

/** Fits the bar, and what a call saved, to their words. */
export function fitAll(): void {
  fitBar();
  fitCall();
}

/** Refits the bar and the call as the keyboard comes and goes, and once a press has had its click. */
function watchBar(): void {
  let at = [0, 0];
  let presses = 0;
  const released = () => {
    const press = presses;
    setTimeout(() => {
      if (press !== presses) return; // another began meanwhile, which has a release of its own
      pressing = false;
      fitAll();
    });
  };
  document.defaultView?.addEventListener("resize", fitAll);
  document.addEventListener("focusin", fitAll);
  document.addEventListener("focusout", ({ relatedTarget }) => relatedTarget || fitAll());
  const held = ({ clientX, clientY }: PointerEvent) => {
    at = [clientX, clientY];
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      presses += 1;
      pressing = true;
      held(event);
    },
    true,
  );
  document.addEventListener("pointerup", released, true);
  document.addEventListener("pointercancel", released, true);
  // A menu or another window may take the release. A move that goes nowhere from where the button was last
  // held is the browser's own: it sends one, with no button in it, when what is under a held pointer shifts.
  document.addEventListener("pointermove", (event) => {
    const { buttons, clientX, clientY } = event;
    if (buttons) return held(event);
    if (pressing && (clientX !== at[0] || clientY !== at[1])) released();
  });
}

export function keepFocus(): Focus {
  watchBar();
  let wanted: string | null = null;
  let near: string[] = [];
  /** How often the user has turned to something, which a redraw that puts focus back isn't. */
  let turns = 0;
  let restoring = false;
  document.addEventListener("focusin", (event) => {
    wanted = selectorOf(event.target as Element);
    near = nearTo(event.target as Element);
    if (!restoring) turns++;
  });
  // A click on nothing in particular lets go of focus on purpose.
  document.addEventListener("pointerdown", (event) => {
    if (onMicrophone(event)) return;
    wanted = null;
    turns++;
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
    restoring = true;
    focus([wanted, ...near].find((one) => document.querySelector(one)) ?? SELECTED);
    restoring = false;
  };
  const to = (selector: string) => {
    wanted = selector;
    near = [];
    focus(selector);
    reveal(selector);
  };
  return {
    restore,
    to,
    later() {
      const was = turns;
      return (selector) => {
        if (turns === was) to(selector);
      };
    },
    drop() {
      wanted = null;
      (document.activeElement as HTMLElement | null)?.blur();
    },
  };
}

/** Whether a key pressed here is text or belongs to a control, never a shortcut. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  const kept = [byTestId(IDS.panel), byTestId(IDS.call), byTestId(IDS.repoList)];
  return target.closest(["input, textarea, select, [contenteditable]", ...kept].join()) !== null;
}

export type Shortcut = "j" | "k" | "a" | "s" | "z";

/**
 * Calls `press` for J, K, A, S and Z, and `leave` for Escape anywhere, while its repo is on show. Every other
 * key pressed outside a field is first put to `held`, which says whether it is to do nothing.
 */
export function listenForKeys(
  press: (key: Shortcut) => void,
  leave: () => void,
  held: () => boolean,
  shown: () => boolean,
): void {
  const pressed = (event: KeyboardEvent) => {
    if (event.key === "Escape") return leave();
    if (typing(event.target) || held()) return;
    const key = event.key.toLowerCase();
    if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
    if (/^[jkasz]$/.test(key)) press(key as Shortcut);
  };
  document.addEventListener("keydown", (event) => {
    if (shown()) pressed(event);
  });
}
