// The page's parts, as every look has them: what needs the user, who works on what, finished work and
// what a call is shaping (call-parts.ts), each a region with a name, in that order. Each look places and
// draws them; `.finished` and `.jump` are in base.css.
import { type Child, h, type Props, type VNode } from "../window/h.ts";
import { type Act, type Group, IDS, type TicketView } from "../window/view.ts";

/** Finished work is one part with two groups in it: what to try, and what has shipped. */
const inFinished = ({ category }: Group) => category === "ready" || category === "shipped";

/** The groups as `draw` has them, the finished ones in a part of their own. */
export const parts = (groups: Group[], draw: (group: Group) => Child): Child[] => [
  ...groups.filter((one) => !inFinished(one)).map(draw),
  h(
    "section",
    { key: "finished", class: "finished", "aria-label": "Finished work to try" },
    groups.filter(inFinished).map(draw),
  ),
];

/** A group's box: a part by itself, or a group within the finished work. */
export const groupBox = (group: Group, props: Props, ...inside: Child[]): VNode => {
  const { category, label } = group;
  const half = inFinished(group);
  return h(
    half ? "div" : "section",
    {
      ...{ key: category, "aria-label": label, ...(half && { role: "group" }) },
      ...{ "data-testid": IDS.group, "data-category": category, ...props },
    },
    ...inside,
  );
};

/**
 * A group's heading: a button that goes to the group's first ticket, or only text while the group is
 * empty. Each look's CSS styles the h2.
 */
export function groupHeading(group: Group, name: string, act: Act, ...inside: Child[]): VNode {
  const { category, cards } = group;
  if (!cards.length) return h("h2", { class: name }, inside);
  const onclick = () => act({ do: "openGroup", category });
  const jump = {
    type: "button",
    class: "jump",
    "data-testid": IDS.groupJump,
    "data-id": category,
    onclick,
  };
  return h("h2", { class: name }, h("button", jump, inside));
}

/**
 * What just happened to the open ticket. Read out once: what counts down is only seen, and the words
 * that are heard stay as they are.
 */
export const noteLine = ({ note, still }: TicketView, name: string, ...before: Child[]): Child =>
  note !== null && [
    h("p", { key: "heard", class: "unseen", role: "status" }, still ?? note),
    h(
      "p",
      { key: "note", class: name, "aria-hidden": "true" },
      before,
      h("span", { "data-testid": IDS.note }, note),
    ),
  ];

/** Whether a ticket has nothing under its text: nothing to say, to advise or to press. */
export const noFoot = ({ note, latest, advice, actions }: TicketView): boolean =>
  note === null && latest === null && !advice && actions.length === 0;

/** What iStack would do about the open ticket, and why, beside its buttons. */
export const adviceLine = ({ advice }: TicketView, name: string): Child =>
  advice &&
  h(
    "p",
    { key: "advice", class: name, "data-testid": IDS.advice },
    h("b", null, advice.pick),
    ` ${advice.why}`,
  );
