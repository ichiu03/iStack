// The checks a change loosens, on a finished ticket: the part every look shares. Each look frames it
// its own way; its layout is in base.css. All of it is a child, so it is only ever text.
import { type Child, h } from "../window/h.ts";
import { IDS, type LoosenedView } from "../window/view.ts";

/** The heading over it. */
export const LOOSENED = "Checks it loosens";

export const loosenedBody = ({ intro, rows, says }: LoosenedView): Child =>
  h(
    "div",
    { class: "loosened", "data-testid": IDS.loosened },
    h("p", null, intro),
    rows.length > 0 &&
      h(
        "ul",
        null,
        rows.map(({ check, file, before, after }, i) =>
          h(
            "li",
            { key: `${i}`, "data-testid": IDS.loosenedCheck },
            h("p", { class: "loosened-check" }, h("b", null, check), " ", h("span", null, file)),
            h("p", null, before),
            h("p", null, after),
          ),
        ),
      ),
    says !== null && h("p", { "data-testid": IDS.loosenedSays }, says),
  );
