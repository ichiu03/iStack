// So a double-click must not press what came in the button's place too.
import { byTestId } from "./core-focus.ts";
import { IDS } from "./view.ts";

/** The buttons that go, or swap for another under the pointer, once they are pressed. */
const ONCE = [
  ...[IDS.action, IDS.noticeAction, IDS.tastePick, IDS.reportButton],
  ...[IDS.autopilotAction, IDS.autopilotOff, IDS.copyChoice, IDS.cleanLeftovers],
  ...[IDS.questionPick, IDS.questionSend, IDS.repoPick, IDS.repoOpen],
];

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
