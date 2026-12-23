// The last View the window's core drew, for tests with no page: they mock the looks with `drawn` and
// the renderer with `nothingDrawn`. Apart from core-window.ts, which loads the core those stand in.
import type { Act, View } from "../app/src/window/view.ts";

export const page = { view: null as unknown as View, act: (() => {}) as Act };
const render = (view: View, act: Act) => {
  Object.assign(page, { view, act });
};
/** In place of app/src/looks/index.ts. */
export const drawn = { looks: { midnight: { render } } };
/** In place of app/src/window/h.ts. */
export const nothingDrawn = { render: () => {} };
