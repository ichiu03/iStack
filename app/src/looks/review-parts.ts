// A finished ticket's page as it is read before the user's yes, the same from top to bottom in every look:
// why it needs them, what was built, how to try it, the proof for each check, the risky parts, then the
// rest, with the buttons under it. Each look draws the parts; their order is here.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type TicketView } from "../window/view.ts";
import { CHECKERS } from "./agent-parts.ts";
import { isCopyNote } from "./leftover-parts.ts";
import { CHECKS, checksBody, SEE } from "./see-parts.ts";
import { TESTS, testsPart } from "./tests-part.ts";
import { askedParts, WANTED } from "./wanted-part.ts";

export { askedParts }; // parts of the page as well

/** The keys of the parts that have a place of their own here; all but `because` are their headings too. */
export const PART = {
  ...{ built: "What was done", see: SEE, done: "Definition of done", wanted: WANTED },
  ...{ checkers: CHECKERS, checks: CHECKS, tests: TESTS },
  ...{ noPstack: "Without pstack", unchecked: "Checked with the rest", because: "because" },
};
const RISKY = "The risky parts";

/**
 * The parts that come first, by their keys: why it needs the user, in sight without a scroll (midnight has
 * that under its title), with what it asks about a copy, what was built, whether that went without pstack and how
 * to try it, then the proof: `done`, the proof the user wanted and what fresh agents found.
 */
const FIRST = [
  ...[PART.built, PART.noPstack, PART.see],
  ...[PART.done, PART.wanted, PART.checkers],
];
/** What `riskyBody` says, so it isn't said by itself as well. */
const IN_RISKY = [PART.tests, PART.checks];

const keyOf = (part: Child) =>
  part && typeof part === "object" && "props" in part ? part.key : null;

/**
 * `parts` in the order they are read before a yes, with what is risky after the proof, in a part the look
 * draws; as they came for any other ticket.
 */
export function readingOrder(
  ticket: TicketView,
  parts: Child[],
  act: Act,
  part: (heading: string, body: VNode) => VNode,
): Child[] {
  if (!ticket.review) return parts;
  const first = [
    ...parts.filter((one) => keyOf(one) === PART.because),
    ...parts.filter((one) => isCopyNote(keyOf(one))),
    ...FIRST.map((key) => parts.find((one) => keyOf(one) === key)),
  ];
  const rest = parts.filter((one) => !first.includes(one) && !IN_RISKY.includes(keyOf(one) ?? ""));
  return [...first, part(RISKY, riskyBody(ticket, act)), ...rest];
}

/** All else that is risky about it: what can't be undone, a high risk, and the tests and checks it changes. */
const riskyBody = ({ because, review, tests, checks }: TicketView, act: Act): VNode =>
  h(
    "div",
    { class: "risky", "data-testid": IDS.risky },
    review?.risks.map((risk) => h("p", null, risk)),
    tests && [h("h4", { key: "tests" }, TESTS), testsPart(tests)],
    checks && [h("h4", { key: "checks" }, CHECKS), checksBody(checks, act)],
    !review?.risks.length &&
      !tests &&
      !checks &&
      h("p", null, `iStack found nothing ${because ? "else " : ""}risky in it.`),
  );

/**
 * What a sentence says of how it came about, each in the look's own `section`, which is left out where there is
 * nothing to say: that it went without pstack, and that a small part of it got no answer by itself.
 */
export const saidParts = (
  { withoutPstack, uncheckedPart }: TicketView,
  section: (heading: string, body: VNode) => VNode,
): (VNode | null)[] => {
  const say = (heading: string, id: string, said?: string) =>
    said ? section(heading, h("p", { "data-testid": id }, said)) : null;
  return [
    say(PART.noPstack, IDS.withoutPstack, withoutPstack),
    say(PART.unchecked, IDS.uncheckedPart, uncheckedPart),
  ];
};
