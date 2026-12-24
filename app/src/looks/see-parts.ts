// Seeing finished work for oneself: the parts every look shares. Each look puts them under a heading
// of its own; base.css lays the `see-` classes out and the look's CSS colours them. All the text is a
// child, so it is only ever text.
import { type Child, h, type VNode } from "../window/h.ts";
import { type ChecksView, type DoneRow, IDS, type RunView, type SeeView } from "../window/view.ts";

/** What each look calls it. */
export const SEE = "See it for yourself";

/** What there is to click, to type or to read, then what trying it means and how far that is. */
export const seeBody = (see: SeeView): VNode =>
  h(
    "div",
    { class: "see", "data-testid": IDS.see },
    see.lead && h("p", null, see.lead),
    see.missing && h("p", { class: "see-soft" }, see.missing),
    see.stepsBy && h("p", { class: "see-soft" }, see.stepsBy),
    see.steps.length > 0 && h("ol", { class: "see-steps" }, see.steps.map(drawStep)),
    see.runs.map(({ command, output }) =>
      h(
        "div",
        { class: "see-run" },
        command && h("code", null, command),
        drawOutput("It says this prints", null, output),
      ),
    ),
    see.checks.map(({ before, after, confirmed }) => [
      h(
        "div",
        { class: "see-check" },
        before && drawOutput("Before", before.command, before.output),
        after && drawOutput("After", after.command, after.output),
      ),
      confirmed && h("p", { class: "see-soft" }, confirmed),
    ]),
    see.risk && h("p", { class: "see-soft" }, see.risk),
    see.trying &&
      h(
        "p",
        {
          ...{ class: "see-trying", "data-testid": IDS.trying, "data-tone": see.trying.tone },
          role: see.trying.tone === "problem" ? "alert" : "status",
        },
        see.trying.text,
      ),
  );

const drawStep = (step: SeeView["steps"][number]): VNode =>
  h("li", null, step.do, h("span", { class: "see-soft" }, `You should see: ${step.see}`));

/** What came out, under its label and the command that gave it (null: already shown, or unknown). */
const drawOutput = (label: string, command: RunView["command"], output: string): VNode =>
  h(
    "div",
    { class: "see-run" },
    h("p", { class: "see-soft" }, `${label}:`),
    command && h("code", null, command),
    h("pre", { tabindex: "0", role: "group", "aria-label": label }, output),
  );

/** How a done item was checked and what came out, under it; nothing when nobody has looked. */
export const doneResults = (id: string, results: DoneRow["results"] = []): Child =>
  results.length > 0 &&
  h(
    "ul",
    { class: "see-results", "data-testid": IDS.doneResults, "data-id": id },
    results.map(({ text, picture }) =>
      h("li", null, text, picture && h("img", { class: "see-picture", src: picture, alt: text })),
    ),
  );

/** The heading over what its change does to the tests and checks that judge it. */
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
