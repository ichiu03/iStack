// The midnight look: markup only. Its CSS is app/static/looks/midnight.css.
import { h } from "../window/h.ts";
import { IDS, type LookModule } from "../window/view.ts";

/** Placeholder until the look is built. */
export const midnight: LookModule = {
  id: "midnight",
  render: (view) => h("main", { "data-testid": IDS.window, "data-look": view.look }, "midnight"),
};
