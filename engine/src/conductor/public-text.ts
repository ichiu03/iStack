// A PR's title and body as they may be public: no home folder, the run's files named as in the repo,
// no markdown link to something on this machine, and no mention, which would message someone. Code is
// quoted as it is, but for those paths. Its commits' messages, with no mention: commit-words.ts.
import { inRepo } from "./handed-in.ts";
import { noHome } from "./review-words.ts";

/** What a link goes to when only this machine has it: a file, by its path or URL, or a local server. */
const LOCAL = String.raw`(?:file:|~\/|\/(?:Users|home|root|private|var|tmp)\/|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])[:/])`;
/** The rest of its address: in angle brackets, or with each bracket in it closed, or up to one. */
const ENDS = [
  String.raw`<${LOCAL}[^>\n]{0,2000}>[^)\n]{0,300}`,
  String.raw`${LOCAL}(?:[^()\n]|\([^()\n]{0,300}\)){0,2000}`,
  String.raw`<?${LOCAL}[^)\n]{0,2000}`,
];
/** A link's words: they may go on over lines of a paragraph, and hold brackets that close. */
const WORDS = String.raw`(?:[^\][\n]|\n(?![ \t>]*\n)|\[[^\][\n]{0,300}\]){0,300}`;
const LOCAL_LINK = new RegExp(String.raw`!?\[(${WORDS})\]\((?:${ENDS.join("|")})\)`, "dgi");

/** A fence's first line: what may come before it in a list or a quote, its marks, and the rest. */
const FENCE = /^((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})(.*)$/s;
const FENCE_END = /^([ \t>]*)(`{3,}|~{3,})\s*$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s/;
/** A line, less its quote marks, that no code span of the line before can go on in. */
const NEW_BLOCK = /^\s*(?:$|(?:[-*+]|#{1,6}|\d{1,9}[.)])(?:\s|$))/;
/** The line under a table's head. */
const TABLE_RULE = /^[\s>]*[|:-][\s|:-]*$/;
/** Where a code span may start, or a backslash that keeps a backtick from doing so. */
const OPENS = /\\[\\`]|`+/g;

const hidden = (code: string) => code.replace(/[^\n]/g, "x");

/** One block's text with its code spans hidden: each up to the next as many backticks. */
function hideSpans(block: string): string {
  let shown = "";
  let at = 0;
  const unclosed = new Set<number>();
  for (const { 0: marks, index } of block.matchAll(OPENS)) {
    if (index < at || marks.startsWith("\\") || unclosed.has(marks.length)) continue;
    const close = new RegExp(`(?<!\`)\`{${marks.length}}(?!\`)`, "g");
    close.lastIndex = index + marks.length;
    if (!close.test(block)) unclosed.add(marks.length);
    else {
      shown += block.slice(at, index) + hidden(block.slice(index, close.lastIndex));
      at = close.lastIndex;
    }
  }
  return shown + block.slice(at);
}

/** The quote marks a line starts with. */
const quoteOf = (line: string) => /^(?:[ \t]*>)*/.exec(line)?.[0] ?? "";
/** How many quotes a line is in. */
const quotes = (line: string) => quoteOf(line).split(">").length - 1;

interface Fence {
  marks: string;
  /** How far in it starts. */
  indent: number;
  quotes: number;
}

/** The fence that is open after `line`, with `open` open before it. */
function fenceAfter(line: string, open: Fence | null): Fence | null {
  if (open) {
    const [, before = "", marks = ""] = FENCE_END.exec(line) ?? [];
    const near = before.length <= open.indent + 3 && quotes(before) === open.quotes;
    return near && marks.startsWith(open.marks) ? null : open;
  }
  const [, before = "", marks = "", after = ""] = FENCE.exec(line) ?? [];
  const isSpan = marks.startsWith("`") && after.includes("`");
  return marks && !isSpan ? { marks, indent: before.length, quotes: quotes(before) } : null;
}

/** The lines of fences; one ends with the quote it is in. */
function fencedLines(lines: string[]): Set<number> {
  const fenced = new Set<number>();
  let fence: Fence | null = null;
  for (const [i, line] of lines.entries()) {
    const open: Fence | null = fence && quotes(line) >= fence.quotes ? fence : null;
    fence = fenceAfter(line, open);
    if (open || fence) fenced.add(i);
  }
  return fenced;
}

/** The lines of code: `fenced`, and those set off by a blank line and indentation, but not in a list. */
function codeLines(lines: string[], fenced: Set<number>): Set<number> {
  const code = new Set(fenced);
  let inList = false;
  let apart = true; // from the paragraph before
  for (const [i, line] of lines.entries()) {
    if (apart && /^\S/.test(line)) inList = false;
    inList ||= !fenced.has(i) && LIST_ITEM.test(line);
    if (apart && !inList && /^(?: {4}| {0,3}\t)/.test(line)) code.add(i);
    apart = code.has(i) || !line.trim();
  }
  return code;
}

/** Whether no code span of the line `above` can go on in `line`. */
const startsBlock = (line: string, above = "") =>
  NEW_BLOCK.test(line.slice(quoteOf(line).length)) || quotes(line) > quotes(above);

/** The lines of tables: a head with a rule under it, and what follows up to another block. */
function tableLines(lines: string[], code: Set<number>): Set<number> {
  const table = new Set<number>();
  for (const [i, line] of lines.entries()) {
    const under = lines[i + 1] ?? "";
    const isHead = line.includes("|") && under.includes("-") && TABLE_RULE.test(under);
    const goesOn = table.has(i - 1) && !startsBlock(line);
    if (!code.has(i) && (isHead || goesOn)) table.add(i);
  }
  return table;
}

/** The text cut into code, and blocks that a code span stays within; a table's are its cells. */
function blocks(text: string): { isCode: boolean; text: string }[] {
  const lines = text.split(/(?<=\n)/);
  const code = codeLines(lines, fencedLines(lines));
  const table = tableLines(lines, code);
  const all: { isCode: boolean; text: string }[] = [];
  for (const [i, line] of lines.entries()) {
    const isCode = code.has(i);
    const above = isCode || startsBlock(line, lines[i - 1]) ? undefined : all.at(-1);
    if (table.has(i))
      all.push(...line.split(/(?<!\\)(?=\|)/).map((cell) => ({ isCode, text: cell })));
    else if (above && !above.isCode) above.text += line;
    else all.push({ isCode, text: line });
  }
  return all;
}

/** The text, as long as it was, with its code hidden: nothing in code is a link. */
const withoutCode = (text: string) =>
  blocks(text)
    .map((one) => (one.isCode ? hidden(one.text) : hideSpans(one.text)))
    .join("");

/** The text with the words of each link to this machine in place of the link. */
function unlinked(text: string): string {
  let kept = "";
  let at = 0;
  for (const { 0: link, index, indices } of withoutCode(text).matchAll(LOCAL_LINK)) {
    const [from, to] = indices?.[1] ?? [index, index];
    kept += text.slice(at, index) + text.slice(from, to);
    at = index + link.length;
  }
  return kept + text.slice(at);
}

/** Where GitHub sees no mention, and which so stay whole: a web address, a link's own, a bot's email. */
const NO_MENTION = [
  "(?<![^\\s*_~(<\"'])(?:https?:\\/\\/|www\\.)[a-z0-9-]{1,63}(?:\\.[a-z0-9-]{1,63})+[/:?#][^\\s<>)|`]*",
  "(?<=\\[[^\\[\\]\\n]{0,200}\\]\\()[^\\s()<>]+(?=\\))",
  "\\[bot\\]@[a-z0-9-]+\\.[a-z0-9]",
];
/** What it may read as the start of one: an `@`, written out or as HTML does, in no address and not broken yet. */
const AT = "(?<![a-z0-9])(?:@|&(?:commat|#0{0,9}64|#x0{0,9}40);)(?![\\s\\u200b]|$)";
const MENTION = new RegExp(`${NO_MENTION.join("|")}|(${AT})`, "gi");

/**
 * The text with a zero-width space after each such `@`, so nobody is messaged. `shown` is the same
 * text with what GitHub sees no mention in hidden.
 */
export const unmentioned = (text: string, shown = text): string =>
  text.replace(MENTION, (found, mention: string | undefined, at: number) =>
    mention && shown.startsWith(found, at) ? `${found}\u200b` : found,
  );

/** The same, but for what stands in code. */
const outsideCode = (text: string) => unmentioned(text, withoutCode(text));

/** A PR's title or body as it may be public. Twice, since a link's words may be a picture. */
export const publicText = (text: string, clone: string): string =>
  outsideCode(unlinked(unlinked(noHome(inRepo(text, clone)))));

/**
 * GitHub's closing keywords, however many in a row, as one left would close it too; then the issue they close,
 * if they do: `#N`, `owner/repo#N` or its URL.
 */
const CLOSER =
  /\b(?:(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+)+(?:((?:[\w.-]+\/[\w.-]+)?#(\d+)|https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/issues\/(\d+))\b)?/gi;

/**
 * The text with closing keywords for any issue but `number` of `repo` dropped, keeping the reference, so a
 * PR can't close other issues; and whether it closes that one.
 */
export function closingOnly(text: string, repo: string, number: number) {
  let closes = false;
  const kept = text.replace(CLOSER, (whole, ref: string | undefined, short, urlRepo, urlNumber) => {
    if (!ref) return whole;
    const target = urlRepo ?? (ref.includes("/") ? ref.split("#")[0] : repo);
    const own =
      target.toLowerCase() === repo.toLowerCase() && Number(short ?? urlNumber) === number;
    closes ||= own;
    return own ? whole : ref;
  });
  return { text: kept, closes };
}
