// A finished ticket's page as it is read before the user's yes, the same from top to bottom in every look:
// what was built, how to try it, the proof for each check, the risky parts, then the rest, with the
// buttons under it. Each look draws the parts; their order is here.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type ResultsView, type TicketView } from "../window/view.ts";
import { CHECKERS } from "./agent-parts.ts";
import { CHECKS, checksBody, SEE } from "./see-parts.ts";
import { TESTS, testsPart } from "./tests-part.ts";

export { testsPart }; // a part of the page as well

/** The keys of the parts that have a place of their own here; all but `because` are their headings too. */
export const PART = {
  ...{ built: "What was done", see: SEE, done: "Definition of done" },
  ...{ checkers: CHECKERS, checks: CHECKS, tests: TESTS },
  because: "because",
};
const RISKY = "The risky parts";

/** The parts that come first, by their keys: the proof is `done` and what fresh agents found of it. */
const FIRST = [PART.built, PART.see, PART.done, PART.checkers];
/** What `riskyBody` says, so it isn't said by itself as well. */
const IN_RISKY = [PART.because, PART.tests, PART.checks];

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
  const first = FIRST.map((key) => parts.find((one) => keyOf(one) === key));
  const rest = parts.filter((one) => !first.includes(one) && !IN_RISKY.includes(keyOf(one) ?? ""));
  return [...first, part(RISKY, riskyBody(ticket, act)), ...rest];
}

/** All that is risky about it: what to look at, why it needs the user, and the tests and checks it changes. */
const riskyBody = ({ because, review, tests, checks }: TicketView, act: Act): VNode =>
  h(
    "div",
    { class: "risky", "data-testid": IDS.risky },
    because && h("p", { "data-testid": IDS.because }, because),
    review?.risks.map((risk) => h("p", null, risk)),
    tests && [h("h4", { key: "tests" }, TESTS), testsPart(tests)],
    checks && [h("h4", { key: "checks" }, CHECKS), checksBody(checks, act)],
    !because &&
      !review?.risks.length &&
      !tests &&
      !checks &&
      h("p", null, "iStack found nothing risky in it."),
  );

/** Among the results: how long the user looks before a yes, and which of those went wrong later. */
export const approvalsLine = ({ approvals }: ResultsView, name: string): Child =>
  approvals && h("p", { key: "approvals", class: name, "data-testid": IDS.approvals }, approvals);
