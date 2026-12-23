// A pull request's own words as plain sentences for the page: paragraphs and list items without
// their markdown marks. Code blocks, tables, headings and comments are left out. What comes back is
// still untrusted text, to be escaped where it is shown.
import { section } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";

const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
const SKIPPED = /^\s*(?:\||#{1,6}\s|!\[|>)/;

/** `**bold**`, `` `code` `` and `[text](link)` as the words alone. */
const unmarked = (text: string) =>
  text
    .replace(/!?\[([^\][]{1,300})\]\([^()\s]{1,500}\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The first of these sections the body has, as paragraphs and list items; [] when it has none. */
export function prose(body: string, headings: string[]): string[] {
  const lines = headings.map((heading) => section(body, heading)).find((one) => one !== null) ?? [];
  const blocks: string[] = [];
  let open = false;
  for (const line of lines) {
    const kept = line.trim() !== "" && !SKIPPED.test(line);
    if (kept && open && !ITEM.test(line)) blocks.push(`${blocks.pop()} ${line}`);
    else if (kept) blocks.push(line.replace(ITEM, ""));
    open = kept;
  }
  return blocks.map((block) => plain(unmarked(block), 600)).filter(Boolean);
}
