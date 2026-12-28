// What the looks share of the existing tests a ticket or a draft changes, but for its section and colours.
import { h, type VNode } from "../window/h.ts";
import { IDS, type TestsView } from "../window/view.ts";

export const TESTS = "Tests it changes";

export const testsPart = ({ rows, warning }: TestsView): VNode =>
  warning !== null
    ? h("p", { class: "tests-warning", "data-testid": IDS.testsWarning }, warning)
    : h(
        "ul",
        { class: "tests" },
        rows.map(({ path, why }, i) =>
          h(
            "li",
            { key: `${i} ${path}`, "data-testid": IDS.test },
            h("strong", null, path),
            h("span", null, `: ${why}`),
          ),
        ),
      );
