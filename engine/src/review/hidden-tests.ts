// Whether a test file turns a test off where its words (code-words.ts) don't show it, for test-calls.ts: in the
// code inside a template or an element, which is read as one word, or in what was taken for something else.
import type { Token } from "./code-words.ts";

const GAP = String.raw`(?:\s|\/\/[^\n\r\u2028\u2029]*(?=[\n\r\u2028\u2029])|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;
const OFF = "(?:skip|only|todo|fixme|fails?|failing|skipIf|runIf)";
const OFF_ALONE = "(?:x(?:it|test|describe|suite|context|specify)|fit|fdescribe)";
/** `xit(`, and `it.skip(`, `it.skip.each(` or `(it.skip)(`: what is asked of a test there. */
const ASKED = [
  String.raw`(?<![\w$.])${OFF_ALONE}(?=${GAP}[(.\x60])`,
  String.raw`\.${GAP}${OFF}(?![\w$])(?=${GAP}[(.\x60<[?!)])`,
];
const ASKS = new RegExp(ASKED.join("|"), "g");
/** That, and `it.skip` by itself, `it["skip"]`, `{ skip: true }`, `const { skip } = it` and `skip()`. */
const NAMES = new RegExp(
  [
    ...ASKED,
    String.raw`\.${GAP}${OFF}(?![\w$])`,
    String.raw`[{,[]${GAP}["'\x60]?${OFF}["'\x60]?(?=${GAP}[:,}\]])`,
    String.raw`(?<![\w$.])skip(?=${GAP}\()`,
  ].join("|"),
  "g",
);
const isOff = new RegExp(`^.${OFF}.$`);

/** Words as a text, less what is said in the texts and patterns among them. */
const asText = (tokens: Token[]) =>
  tokens
    .map(({ kind, text }) => (/^(?:text|pattern)$/.test(kind) && !isOff.test(text) ? '""' : text))
    .join(" ");

const count = (text: string, what: RegExp) => text.match(what)?.length ?? 0;

/**
 * Whether `source` may turn a test off where `tokens` doesn't show it. In a file with elements any mention counts
 * that the words don't have, also one in a remark or a text: an element read wrong can take in all that follows.
 */
export function hidesTests(source: string, tokens: Token[], hasElements: boolean): boolean {
  if (hasElements) return count(source, NAMES) > count(asText(tokens), NAMES);
  // The words of each come together, in their order.
  const all = [...tokens];
  for (const one of all) for (const its of one.inside ?? []) all.push(its);
  const isPattern = ({ kind, text }: Token) => kind === "pattern" && count(text, ASKS) > 0;
  return all.some(isPattern) || count(asText(all.slice(tokens.length)), ASKS) > 0;
}
