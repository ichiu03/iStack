// A pull request's own words as plain sentences, for the page that tries it and for the window:
// paragraphs and list items without their markdown marks. Code blocks, tables, headings and comments
// are left out. What comes back is still untrusted text, to be escaped where it is shown.
import { section } from "./markdown.ts";
import { plain } from "./plain.ts";

/** The sections that say what a pull request changed, the first it has being read. */
export const CHANGED = ["## Summary", "## What and why"];

const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const SKIPPED = /^\s*(?:\||#{1,6}\s|!\[|>|(?:[-=*_]\s*){3,}$)/;
/** A code block that `section` leaves in: one inside a list item, or made by its indent alone. */
const FENCE = /^\s*(?:`{3}|~{3})/;
const INDENTED = /^(?: {4}|\t)/;

/** The most of one paragraph that is read. */
const READ = 2000;

/** The lines of the first of these sections the body has; [] when it has none. */
const firstOf = (body: string, headings: string[]): string[] =>
  headings.map((heading) => section(body, heading)).find((one) => one !== null) ?? [];

/** The lines with what `section` leaves of the code blocks blank. */
function withoutCode(lines: string[]): string[] {
  let fenced = false;
  let listed = false; // where an indent goes on with the item
  const kept: string[] = [];
  for (const line of lines) {
    const fence = FENCE.test(line);
    if (fence) fenced = !fenced;
    if (/^\S/.test(line)) listed = ITEM.test(line);
    const indented = !listed && !kept.at(-1)?.trim() && INDENTED.test(line);
    kept.push(fence || fenced || indented ? "" : line);
  }
  return kept;
}

/** The first of these sections the body has, as paragraphs and list items. */
function blocks(body: string, headings: string[]): string[] {
  const found: string[] = [];
  let open = false;
  for (const line of withoutCode(firstOf(body, headings))) {
    const kept = line.trim() !== "" && !SKIPPED.test(line);
    if (kept && open && !ITEM.test(line)) found.push(`${found.pop()} ${line}`);
    else if (kept) found.push(line.replace(ITEM, ""));
    open = kept;
  }
  return found.map((one) => one.slice(0, READ));
}

/** `**bold**`, `` `code` `` and `[text](link)` as the words alone. */
const unmarked = (text: string) =>
  text
    .replace(/!?\[([^\][]{1,300})\]\([^()\s]{1,500}\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The first of these sections the body has, as sentences; [] when it has none. */
export const prose = (body: string, headings: string[]): string[] =>
  blocks(body, headings)
    .map((block) => plain(unmarked(block), 600))
    .filter(Boolean);

/** What is no words of its own, in the order it is taken out, and what is left of it. */
const MARKUP: [RegExp, string][] = [
  [/!\[[^\][]{0,300}\](?:\([^()]{0,500}\)|\[[^\][]{0,100}\])/g, ""],
  [/\[([^\][]{0,300})\](?:\([^()]{0,500}\)|\[[^\][]{0,100}\])/g, "$1"],
  [/<\/?[a-z][^<>]{0,500}>/gi, ""],
  [/\bhttps?:\/\/\S{0,500}[^\s.,;:!?)]/gi, "(link)"],
  [/\*\*|__|~~|`/g, ""],
  [/(?<=^|[\s("'])([*_])(?=\S)([^*_]{1,300})(?<=\S)\1(?=$|[\s.,;:!?)"'])/g, "$2"],
  [/\\([!-/:-@[-`{-~])/g, "$1"],
];

/** Stand in for a code span while the marks around it go, as what it holds is no markup. */
const HOLD = /[\ue000\ue001]/g;

/** The words of a paragraph, with no markup and no address in them. */
function words(block: string): string {
  const code: string[] = [];
  const held = block
    .replace(HOLD, " ")
    .replace(/`([^`]{1,300})`/g, (_, span) => `\ue000${code.push(span) - 1}\ue001`);
  const bare = MARKUP.reduce((text, [mark, left]) => text.replace(mark, left), held);
  const whole = bare.replace(/\ue000(\d+)\ue001/g, (_, at) => code[Number(at)] ?? "");
  return plain(whole, READ).replace(/\s+/g, " ").trim();
}

/** The first of these sections the body has, as paragraphs and items with no markup or address in them. */
export const plainly = (body: string, headings: string[]): string[] =>
  blocks(body, headings).map(words).filter(Boolean);

/**
 * "#7" or "owner/repo#7". Its number is taken whole and the next one needs a separator, so that a
 * run of digits can be read in one way only: a hostile description would otherwise hang the engine.
 */
const REF = String.raw`[\w./-]{0,100}#\d{1,9}(?!\d)`;

/** "Closes #7.", with which many a description begins: it says nothing of the change. */
const CLOSES = new RegExp(
  String.raw`(?<=^|[.!?]\s)(?:[Cc]lose[sd]?|[Ff]ix(?:e[sd])?|[Rr]esolve[sd]?):? ` +
    String.raw`${REF}(?:(?:,? and |, )${REF})*(?:\.|$|(?=\s\p{Lu}))`,
  "gu",
);

/** Where one sentence ends and another starts, which may be with a small letter, as "iStack" does. */
const BETWEEN = /(?<=[.!?…]["')\]]{0,2})(?<!\b(?:e\.g|i\.e|etc|vs)\.)\s+/iu;
const ENDS = /[.!?…]["')\]]*$/;

/** How long what a pull request says it changed may be, and in how many sentences. */
const MOST = 300;
const MOST_SENTENCES = 2;

/**
 * What the body says the pull request changed, in its first sentence or two; null when it doesn't
 * say, or not in a sentence short enough. Text for the user, to be shown only as that.
 */
export function changedWords(body: string): string | null {
  for (const block of blocks(body, CHANGED)) {
    const text = words(block).replace(CLOSES, "").trim();
    const said = text.split(BETWEEN).filter((one) => /\p{L}/u.test(one) && !one.endsWith(":"));
    if (!said.length) continue; // it only leads in to what follows
    const whole = said.slice(0, MOST_SENTENCES).map((one) => (ENDS.test(one) ? one : `${one}.`));
    while (whole.join(" ").length > MOST) whole.pop();
    return whole.join(" ") || null;
  }
  return null;
}
