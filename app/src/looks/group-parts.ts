// A group's heading, as every look has it: a button that goes to the group's first ticket, or only
// text while the group is empty. Each look's CSS styles the h2; `.jump` is in base.css.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, type Group, IDS } from "../window/view.ts";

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
