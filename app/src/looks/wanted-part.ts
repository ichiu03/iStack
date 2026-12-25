// What every look says of the user's own part in a ticket or a draft: the proof they want to see, then
// the existing tests their yes lets it change. Each look gives its own section.
import { type Child, h, type VNode } from "../window/h.ts";
import { IDS, type TicketView } from "../window/view.ts";
import { TESTS, testsPart } from "./tests-part.ts";

export const WANTED = "Proof you want";

type Section = (title: string, body: VNode) => VNode;

export const askedParts = (
  { wanted, tests }: Pick<TicketView, "wanted" | "tests">,
  part: Section,
): Child[] => [
  wanted && part(WANTED, h("p", { class: "proof-wanted", "data-testid": IDS.wanted }, wanted)),
  tests && part(TESTS, testsPart(tests)),
];
