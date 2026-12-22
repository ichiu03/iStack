// Where keyboard focus goes when a redraw takes the control that had it, with a page of the test's
// own: only the elements it names, found by the selectors the core asks for.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { byTestId, keepFocus, SELECTED } from "../src/window/core-focus.ts";
import { IDS } from "../src/window/view.ts";

const body = {};
let heard: Record<string, (event: object) => void>;
/** What each selector finds on the page now. */
let page: Map<string, object>;
let focused: string;

const ENTRY = byTestId(IDS.reportEntry, '[data-id="waiting-0"]');
const RESUME = byTestId(IDS.reportButton, '[data-id="waiting-0-resume"]');
const CLOSE = byTestId(IDS.panelClose);

beforeEach(() => {
  heard = {};
  page = new Map();
  focused = "";
  vi.stubGlobal("CSS", { escape: (text: string) => text });
  vi.stubGlobal("document", {
    ...{ body, activeElement: body, querySelector: (one: string) => page.get(one) ?? null },
    addEventListener: (name: string, listener: (event: object) => void) => {
      heard[name] = listener;
    },
  });
  for (const one of [SELECTED, `${ENTRY} button`, CLOSE]) put(one);
});
afterEach(() => vi.unstubAllGlobals());

function put(selector: string) {
  const focus = () => {
    focused = selector;
  };
  page.set(selector, { focus, matches: () => false });
}

/** The report's Resume button, or one of the panel's own, which has focus and then is gone. */
function lose(dataset: object, inEntry: boolean, inPanel = true) {
  const around = new Map<string, object>();
  if (inPanel) around.set(byTestId(IDS.panel), {});
  if (inEntry) {
    around.set(byTestId(IDS.reportEntry), {
      dataset: { testid: IDS.reportEntry, id: "waiting-0" },
    });
  }
  const focus = keepFocus();
  const target = { dataset, closest: (one: string) => around.get(one) ?? null };
  heard.focusin?.({ target });
  focus.restore();
  return focused;
}
const resume = { testid: IDS.reportButton, id: "waiting-0-resume" };

it("stays in the entry whose button is gone, else on the panel's close button", () => {
  expect(lose(resume, true)).toBe(`${ENTRY} button`);
  page.delete(`${ENTRY} button`);
  expect(lose(resume, true)).toBe(CLOSE);
  page.set(`${ENTRY} button`, {});
  expect(lose({ testid: IDS.makeReport }, false)).toBe(CLOSE);
});

it("goes back to the control itself while it is there, and to the ticket once the panel isn't", () => {
  put(RESUME);
  expect(lose(resume, true)).toBe(RESUME);
  for (const one of [RESUME, `${ENTRY} button`, CLOSE]) page.delete(one);
  expect(lose(resume, true)).toBe(SELECTED);
});

it("outside a panel, goes to the selected ticket as before", () => {
  expect(lose({ testid: IDS.action, action: "approve" }, false, false)).toBe(SELECTED);
});
