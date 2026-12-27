// The user's words on a call that turn autopilot on. Only a short list of whole phrases does: each part
// of what they said has to be one, or a word around it, so that a limit ("only #7"), a later, a question or
// a no is asked about again. A yes refused by mistake costs one more question; a no taken for one, a merge.
import { plain } from "../review/plain.ts";
import { Refusal } from "./store.ts";

/** A pattern for the whole of a part, its spaces written as they are read. */
export const whole = (pattern: string) => new RegExp(`^(?:${pattern})$`);

const PILOT = "(?:the )?auto[- ]?pilot(?: mode)?";
const FOR =
  "(?: (?:now|please|tonight|again|too|for (?:me|us|tonight|the night|these|those|them|all of (?:these|those|them)|the new ones?)))*";
/** Asking for it by name. */
const ASKED = whole(
  `(?:(?:please|(?:can|could|would|will) you(?= (?:please )*(?:turn|switch|put|start|enable|activate|engage) )|you can|let's|go ahead and|i want you to) )*(?:(?:turn|switch|put) (?:on ${PILOT}|${PILOT} (?:back )?on)|(?:start|use|enable|activate|engage|go ahead with|go on) ${PILOT}|${PILOT}(?: on)?)${FOR}`,
);
const WHO = "(?:i'?m|i am|we'?re|we are)";
const JUST = "(?:(?:just|now|really|finally|actually|also) )*";
const TO_BED = "(?:to|for) (?:bed|sleep)";
/** Going to bed, of themselves: "I'm off to bed", never "the kids are". */
const BED = whole(
  `(?:(?:${WHO} )?${JUST}(?:(?:going|heading|headed|off)(?: (?:off|up|back|straight|over))?(?: now)? ${TO_BED}|(?:going to|gonna|about to) (?:go|head|get)(?: off)?(?: now)? ${TO_BED}|turning in|calling it a night|hitting the (?:hay|sack))|(?:i'?ll|i will|i (?:${JUST})?(?:have to|need to|gotta)|i'?ve got to) ${JUST}(?:go|head)(?: off)? ${TO_BED}|(?:it'?s |it is )?${JUST}(?:bed ?time|time (?:for bed|to (?:go|head) ${TO_BED}))(?: for me)?)(?: now| for the night| tonight)?`,
);
/** What may stand beside either and changes nothing of it. */
export const BESIDE = whole(
  "|ok|okay|alright|all right|right|well|so|now|then|yes|yeah|yep|sure|please|yes please|go ahead|do it|alfred|hey alfred|thanks|thank you|thanks alfred|i think|bye|night|good ?night|i'?m (?:off|tired|done|done for (?:today|tonight|the day))|(?:see you|talk to you)(?: tomorrow| later| in the morning)?",
);
/** Words that may open a part before what it says. */
const OPENS =
  /^(?:(?:ok|okay|alright|right|well|now|yes|yeah|yep|sure|please|alfred|i think)(?: |$))+/;
/** A request put as a question is still one; any other question isn't. */
const ASKS = /^(?:(?:ok|okay|alfred|please)\W+)*(?:can|could|would|will) you\b/;
const NAMED = /\b(?:auto[- ]?pilot|bed|bed ?time|sleep|good ?night)\b/;
export const MOST_WORDS = 300;

/** What they said, as the phrases here are written. */
export const spoken = (words: string) => words.toLowerCase().replace(/[\u2018\u2019]/g, "'");

/**
 * What they said, in parts: at each mark and each "and", "so" and "then". Quote marks stay in, so what is in
 * them, someone else's words, is none of the phrases above.
 */
export const partsOf = (words: string) =>
  words
    .split(/[.,;:!?\n\u2013\u2014]+|\b(?<!go ahead )(?:and|so|then)\b/)
    .map((part) => part.replace(/\s+/g, " ").trim());

/** A part as it is, or without the words that open it. */
export const says = (part: string, what: RegExp) =>
  what.test(part) || what.test(part.replace(OPENS, ""));

/** What the user said on a call, if that plainly asks for autopilot; else why it can't count as their yes. */
export function readWords(said: string): { words: string; bed: boolean } {
  const words = plain(said, said.length).trim();
  const read = spoken(words);
  const parts = partsOf(read);
  const bed = parts.some((part) => says(part, BED));
  const asked = bed || parts.some((part) => says(part, ASKED));
  const more = parts.some((part) => ![ASKED, BED, BESIDE].some((what) => says(part, what)));
  if (asked && !more && (!read.includes("?") || ASKS.test(read))) {
    return { words: plain(words, MOST_WORDS), bed };
  }
  const why = NAMED.test(read)
    ? "those words may ask, say no, say later or leave something out"
    : "autopilot turns on only when the user names it or says they're going to bed, and those words do neither";
  throw new Refusal(
    400,
    `${why}: ask the user, and give their own words once they are a plain "turn on autopilot" or "I'm going to bed"`,
  );
}
