// A PR's title and body as they may be public: no home folder, the run's files named as in the repo,
// and no markdown link to something on this machine. Code is quoted as it is, but for those paths.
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
const LOCAL_LINK = new RegExp(String.raw`!?\[([^\][\n]{0,300})\]\((?:${ENDS.join("|")})\)`, "dgi");

/** A fence's first line: what may come before it in a list or a quote, its marks, and the rest. */
const FENCE = /^((?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*)(`{3,}|~{3,})(.*)$/s;
const FENCE_END = /^([ \t>]*)(`{3,}|~{3,})\s*$/;
/** A line that no code span of the line before can go on in. */
const NEW_BLOCK = /^\s*(?:$|[-*+>#|]|\d{1,9}[.)]\s)/;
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

interface Fence {
  marks: string;
  /** How far in it starts. */
  indent: number;
}

/** The fence that is open after `line`, with `open` open before it. */
function fenceAfter(line: string, open: Fence | null): Fence | null {
  if (open) {
    const [, before = "", marks = ""] = FENCE_END.exec(line) ?? [];
    const ends = marks.startsWith(open.marks) && before.length <= open.indent + 3;
    return ends ? null : open;
  }
  const [, before = "", marks = "", after = ""] = FENCE.exec(line) ?? [];
  const isSpan = marks.startsWith("`") && after.includes("`");
  return marks && !isSpan ? { marks, indent: before.length } : null;
}

/** The text cut into fenced code, and blocks that a code span stays within; a table's are its cells. */
function blocks(text: string): { fenced: boolean; text: string }[] {
  const all = [{ fenced: false, text: "" }];
  const add = (part: string, fenced: boolean, starts: boolean) => {
    const last = all.at(-1);
    if (last && !starts && last.fenced === fenced) last.text += part;
    else all.push({ fenced, text: part });
  };
  let fence: Fence | null = null;
  for (const line of text.split(/(?<=\n)/)) {
    const was = fence;
    fence = fenceAfter(line, was);
    if (was || fence) add(line, true, !was);
    else if (/^\s*\|/.test(line))
      for (const cell of line.split(/(?<!\\)(?=\|)/)) add(cell, false, true);
    else add(line, false, NEW_BLOCK.test(line));
  }
  return all;
}

/** The text, as long as it was, with its code hidden: nothing in code is a link. */
const withoutCode = (text: string) =>
  blocks(text)
    .map((one) => (one.fenced ? hidden(one.text) : hideSpans(one.text)))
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

/** A PR's title or body as it may be public. Twice, since a link's words may be a picture. */
export const publicText = (text: string, clone: string): string =>
  unlinked(unlinked(noHome(inRepo(text, clone))));
