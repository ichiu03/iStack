// Seeing finished work for oneself: the parts every look shares. Each look puts them under a heading
// of its own; base.css lays the `see-` classes out and the look's CSS colours them. All the text is a
// child, so it is only ever text.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type ChecksView,
  type DoneRow,
  IDS,
  type RunView,
  type SeeView,
} from "../window/view.ts";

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

/** The heading over what its change does to the tests and checks that judge it, or could get past them. */
export const CHECKS = "What the test-change guard asks about";

/** Lines under their name; ones with nothing in them are told in words, as nobody would see them. */
function side(name: string, lines: string | null): Child {
  const blank = lines !== null && !lines.trim() ? lines.split("\n").length : 0;
  const told = lines === null ? "nothing" : blank > 1 ? `${blank} blank lines` : "a blank line";
  if (lines === null || blank) return h("p", { class: "checks-side" }, `${name}: ${told}`);
  return [h("p", { class: "checks-side" }, name), h("pre", null, lines)];
}

const drawBeside = (name: string, lines: string | null): Child =>
  lines?.trim() &&
  h(
    "div",
    { class: "checks-beside" },
    h("p", { class: "checks-side" }, name),
    h("pre", null, lines),
  );

const drawChanges = ({ changes, beside }: ChecksView["files"][number]): Child =>
  changes.map(({ above, before, after, below }, i) =>
    h(
      "div",
      { key: `${i}`, class: "checks-change" },
      drawBeside(beside.above, above),
      side("Before", before),
      side("After", after),
      drawBeside(beside.below, below),
    ),
  );

export const checksBody = ({ intro, files, says, link }: ChecksView, act: Act): Child =>
  h(
    "div",
    { class: "checks-changed", "data-testid": IDS.checks },
    h("p", null, intro),
    files.map((one) =>
      h(
        "div",
        { key: one.file, class: "checks-file", "data-testid": IDS.checksFile },
        h("p", null, h("b", null, one.file)),
        one.facts.map((fact) => h("p", null, fact)),
        // Folded by the page itself, which keeps it open through every redraw.
        one.fold
          ? h("details", null, h("summary", null, one.fold), drawChanges(one))
          : drawChanges(one),
      ),
    ),
    says !== null && h("p", { "data-testid": IDS.checksSays }, says),
    h(
      "button",
      {
        ...{ type: "button", class: "checks-link", "data-testid": IDS.checksLink },
        onclick: () => act({ do: "openLink", link }),
      },
      "See all it changes on GitHub",
    ),
  );
