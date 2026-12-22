// The arcade look: markup only. Its CSS is app/static/looks/arcade.css.
import { h } from "../window/h.ts";
import { IDS, type LookModule } from "../window/view.ts";

/** Placeholder until the look is built. */
export const arcade: LookModule = {
  id: "arcade",
  render: (view) => h("main", { "data-testid": IDS.window, "data-look": view.look }, "arcade"),
};
