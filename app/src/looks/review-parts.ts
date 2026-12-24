// A finished ticket's page as it is read before the user's yes, the same from top to bottom in every look:
// what was built, how to try it, the proof for each check, the risky parts, then the rest, with the
// buttons under it. Each look draws the parts; their order is here.
import { type Child, h, type VNode } from "../window/h.ts";
import { IDS, type ResultsView, type TicketView } from "../window/view.ts";
import { SEE } from "./see-parts.ts";
import { TESTS, testsPart } from "./tests-part.ts";

export const BUILT = "What was done";
export const DONE = "Definition of done";
export const RISKY = "The risky parts";

/** The parts that come first, by their keys. More proof of the checks goes right after DONE. */
const FIRST = [BUILT, SEE, DONE];

const keyOf = (part: Child) =>
  part && typeof part === "object" && "props" in part ? part.key : null;

/** What `riskyBody` says, so it isn't said by itself as well. */
export const BECAUSE = "because";
const IN_RISKY = [BECAUSE, TESTS];

/**
 * `parts` in the order they are read before a yes, with `risky` after the proof; as they came for any
 * other ticket.
 */
export function readingOrder(ticket: TicketView, parts: Child[], risky: VNode): Child[] {
  if (!ticket.review) return parts;
  const first = FIRST.map((key) => parts.find((part) => keyOf(part) === key));
  const rest = parts.filter(
    (part) => !first.includes(part) && !IN_RISKY.includes(keyOf(part) ?? ""),
  );
  return [...first, risky, ...rest];
}

/** All that is risky about it: what to look at, why it needs the user, and the tests it changes. */
export const riskyBody = ({ because, review, tests }: TicketView): VNode =>
  h(
    "div",
    { class: "risky", "data-testid": IDS.risky },
    because && h("p", { "data-testid": IDS.because }, because),
    review?.risks.map((risk) => h("p", null, risk)),
    tests && [h("h4", { key: "tests" }, TESTS), testsPart(tests)],
    !because &&
      !review?.risks.length &&
      !tests &&
      h("p", null, "iStack found nothing risky in it."),
  );

/** Among the results: how long the user looks before a yes, and which of those went wrong later. */
export const approvalsLine = ({ approvals }: ResultsView, name: string): Child =>
  approvals && h("p", { key: "approvals", class: name, "data-testid": IDS.approvals }, approvals);
