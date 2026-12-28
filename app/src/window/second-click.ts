// So a double-click must not press what came in the button's place too.
import { byTestId } from "./core-focus.ts";
import { IDS } from "./view.ts";

const HOLD_MS = 1_000;

/** The buttons that go, or swap for another under the pointer, once they are pressed. */
const ONCE = [
  ...[IDS.action, IDS.noticeAction, IDS.tastePick, IDS.reportButton],
  ...[IDS.autopilotAction, IDS.autopilotOff, IDS.copyChoice, IDS.cleanLeftovers],
  ...[IDS.questionPick, IDS.questionSend, IDS.repoPick, IDS.repoOpen],
];

/**
 * Holds what the mouse does on the page for a second from each call of what it returns, but not on what
 * `free` finds: another page came under the pointer by itself, and the press was meant for the one before.
 */
export function holdClicks(root: Element, free: string): () => void {
  let until = 0;
  const drop = (event: Event) => {
    if (Date.now() >= until || (event.target as Element).closest(free)) return;
    event.preventDefault(); // a press doesn't give the keyboard to a field either
    event.stopPropagation();
  };
  for (const by of ["mousedown", "click"]) root.addEventListener(by, drop, true);
  return () => {
    until = Date.now() + HOLD_MS;
  };
}

export function dropSecondClicks(root: Element): void {
  /** The click before this one was on one of those. */
  let pressedOnce = false;
  const drop = (event: Event) => {
    const again = (event as MouseEvent).detail > 1;
    const on = (event.target as Element).closest(ONCE.map((id) => byTestId(id)).join()) !== null;
    if (again && (on || pressedOnce)) event.stopPropagation();
    if (!again) pressedOnce = on;
  };
  root.addEventListener("click", drop, true);
}
