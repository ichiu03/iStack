// The user's ticks on a question whose choices can all be true, as they go with an answer to it.
import type { AlfredMessage, AlfredQuestion } from "../api.ts";
import { Refusal } from "../conductor/store.ts";

/** The `ticked` of an answer's body; undefined when it is left out, as for a question without ticks. */
export function tickedIn({ ticked, question }: Record<string, unknown>): string[] | undefined {
  if (ticked === undefined || ticked === null) return undefined;
  if (!Array.isArray(ticked) || !ticked.every((one) => typeof one === "string")) {
    throw new Refusal(400, "ticked must be a list of choices");
  }
  if (!question) throw new Refusal(400, "ticked needs the question it answers");
  return ticked;
}

/** What an answer to `question` says of its choices, in their order: which are ticked and which not. */
export function ticksOn(
  question: AlfredQuestion | null,
  ticked: string[] | undefined,
): Pick<AlfredMessage, "ticked" | "unticked"> {
  if (!ticked) return {};
  if (question?.kind !== "tick_all") throw new Refusal(400, "that question takes no ticks");
  const { choices } = question;
  const other = ticked.find((one) => !choices.includes(one));
  if (other !== undefined) throw new Refusal(400, `"${other}" isn't one of the choices`);
  return {
    ticked: choices.filter((one) => ticked.includes(one)),
    unticked: choices.filter((one) => !ticked.includes(one)),
  };
}
