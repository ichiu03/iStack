// What a finished ticket's change does to the tests and checks that judge it: the part every look
// shares. Each look frames it its own way; its layout is in base.css. All of it is a child, so it is
// only ever text.
import { type Child, h } from "../window/h.ts";
import { type ChecksView, IDS } from "../window/view.ts";

/** The heading over it. */
export const CHECKS = "Tests and checks it changes";

const side = (name: string, lines: string): Child => [
  h("p", { class: "checks-side" }, lines ? name : `${name}: nothing`),
  lines && h("pre", null, lines),
];

const drawChanges = (changes: ChecksView["files"][number]["changes"]): Child =>
  changes.map(({ before, after }, i) =>
    h("div", { key: `${i}`, class: "checks-change" }, side("Before", before), side("After", after)),
  );

export const checksBody = ({ intro, files, says }: ChecksView): Child =>
  h(
    "div",
    { class: "checks-changed", "data-testid": IDS.checks },
    h("p", null, intro),
    files.map(({ file, facts, fold, changes }) =>
      h(
        "div",
        { key: file, class: "checks-file", "data-testid": IDS.checksFile },
        h("p", null, h("b", null, file)),
        facts.map((one) => h("p", null, one)),
        // Folded by the page itself, which keeps it open through every redraw.
        fold
          ? h("details", null, h("summary", null, fold), drawChanges(changes))
          : drawChanges(changes),
      ),
    ),
    says !== null && h("p", { "data-testid": IDS.checksSays }, says),
  );
