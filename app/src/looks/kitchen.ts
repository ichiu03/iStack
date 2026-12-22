// The kitchen look: markup only. Its CSS is app/static/looks/kitchen.css.
import { h } from "../window/h.ts";
import { IDS, type LookModule } from "../window/view.ts";

/** Placeholder until the look is built. */
export const kitchen: LookModule = {
  id: "kitchen",
  render: (view) => h("main", { "data-testid": IDS.window, "data-look": view.look }, "kitchen"),
};
