// The proof the user wants to see, as every look says it, in a ticket and in a draft.
import { h, type VNode } from "../window/h.ts";
import { IDS } from "../window/view.ts";

export const WANTED = "Proof you want";

export const wantedPart = (text: string): VNode =>
  h("p", { class: "proof-wanted", "data-testid": IDS.wanted }, text);
