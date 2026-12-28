// What an agent says to the user, in a plan or a question of taste, made plain: sentences with no
// markup, no paths and no logins. Still untrusted: the window shows it only as text, and as the agent's
// own words.
import type { PlanWords } from "../api.ts";
import { lines } from "../review/markdown.ts";
import { words } from "../review/prose.ts";
import { handedText, inRepo } from "./handed-in.ts";
import { noPaths } from "./review-words.ts";
import { findSecret } from "./secrets.ts";

/** The most paragraphs of one part that are kept, and the length each is cut to. */
const MOST = 40;
const LONG = 600;
/** The most of one paragraph that is read. */
const READ = 2_000;
/** The most of a whole plan that is kept. */
const WHOLE = 64_000;

/** A web address: `words` takes it out whole. */
const LINK = String.raw`https?:\/\/[^\s"'\`<>]+`;
/** A path in the repo: with an ending, from here or up, or under a folder that repos have. */
const REPO_PATH = new RegExp(
  String.raw`(${LINK})|(?<![\w./@-])(?:(?:\.{1,2}\/)(?:[\w.@-]{1,100}\/){0,20}([\w.@-]{0,100})` +
    String.raw`|\/?(?:[\w.@-]{1,100}\/){1,20}([\w@-][\w.@-]{0,100}\.[a-z]\w{0,9})` +
    String.raw`|(?:src|app|engine|lib|tests?|docs|e2e|node_modules|\.[a-z][\w-]{0,50})\/(?:[\w.@-]{1,100}\/){0,20}([\w.@-]{0,100}))(?::\d{1,6})?`,
  "g",
);
/** A path in a code span, whatever its folders are called. */
const SPAN_PATH = /`\/?(?:[\w.@-]{1,100}\/){1,20}([\w.@-]{0,100})`/g;

const named = (last: string | undefined) => last || "a folder";

/** The text with every file by its name alone. */
const noFolders = (text: string) =>
  text
    .replace(SPAN_PATH, (_, last) => `\`${named(last)}\``)
    .replace(REPO_PATH, (_, link, ...rest) => link ?? named(rest.slice(0, 3).find(Boolean)));

/** Whether it names a path in the repo; a web address is none. */
export const namesPath = (text: string): boolean =>
  [...text.matchAll(REPO_PATH)].some(([, link]) => link === undefined);

/** An email address, or `@login`; the `@scope` of a package's name is none. */
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g;
const LOGIN = /(?<![\w@])@[a-z\d](?:[a-z\d-]{0,38})(?![\w@/-])/gi;
const noLogins = (text: string) =>
  text.replace(EMAIL, "an email address").replace(LOGIN, "someone on GitHub");

/**
 * A paragraph as its words alone. An address, a path or a login that markup hid ("ht**tps**://") shows only
 * once the markup is gone, so they are looked for again then.
 */
function plainly(text: string, clone: string): string {
  const byName = (one: string) => noFolders(noPaths(inRepo(one, clone)));
  const bare = words(byName(text)).replace(/\bhttps?:\/\/\S+/gi, "(link)");
  return noLogins(byName(bare));
}

const cutTo = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1)}…` : text;

/** One line of an agent's own words, plain, cut to `most` characters. */
export const agentLine = (text: string, clone: string, most: number): string =>
  cutTo(plainly(text.replace(/\s+/g, " "), clone), most);

type Part = "changes" | "breaks" | "proof";

/** The headings of a plan's parts, as its agent is asked to write them. */
export const PLAN_PARTS: Record<Part, string> = {
  changes: "## What will change",
  breaks: "## What could break",
  proof: "## How it will be proven",
};

/** A heading's words, however it is marked, ended or put in capitals. */
const spelled = (line: string) =>
  line
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
/** Which part a heading starts; a title that only says "Plan" leads in to the first. */
const PART_OF = new Map<string, Part>([
  ["plan", "changes"],
  [spelled(PLAN_PARTS.changes), "changes"],
  [spelled(PLAN_PARTS.breaks), "breaks"],
  [spelled(PLAN_PARTS.proof), "proof"],
]);

const QUOTE = /^\s*(?:>\s?)+/;
const ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/;
/** A line that is a paragraph of its own: a heading, or a table's row. */
const ALONE = /^\s*(?:#{1,6}\s|\|)/;
/** What goes with its marks and may say something: a picture, a link's own title, and all but the plainest tags. */
const HIDES =
  /!\[|\]\([^()]*\s|<(?!\/?(?:[biups]|em|strong|br|hr|code|pre|[uo]l|li|div|span|h[1-6])\s?\/?>)\/?[a-z][^<>]{0,500}>/i;

/** A line without what makes it an item, a heading or a table's row. */
const unlisted = (line: string) =>
  /^\s*\|/.test(line)
    ? line
        .split("|")
        .map((cell) => cell.trim())
        .filter(Boolean)
        .join(", ")
    : line
        .replace(ALONE, "")
        .replace(/\s#+\s*$/, "")
        .replace(ITEM, "");

/**
 * Every line of a plan that holds a word, joined to paragraphs, under the part it was written in; what comes
 * before any part is with the first.
 */
function readParts(shown: string[]): Record<Part, string[]> {
  const parts: Record<Part, string[]> = { changes: [], breaks: [], proof: [] };
  let into = parts.changes;
  let open = false; // the next line may go on with the last paragraph
  for (const line of shown.map((one) => one.replace(QUOTE, ""))) {
    const part = PART_OF.get(spelled(line));
    if (part) into = parts[part];
    const said = !part && /[\p{L}\p{N}]/u.test(line);
    const alone = ALONE.test(line);
    if (said && open && !alone && !ITEM.test(line)) into.push(`${into.pop()} ${line.trim()}`);
    else if (said) into.push(unlisted(line));
    open = said && !alone;
  }
  return parts;
}

/**
 * What a plan says, under its three parts; null when it holds no word. Nothing goes missing from it without a
 * word: when its parts can't show all of it, it comes with the whole text too.
 */
export function planWords(text: string, clone: string): PlanWords | null {
  const shown = lines(text);
  const parts = readParts(shown);
  const read = Object.values(parts);
  if (!read.flat().length) return null;
  const all = shown.length === text.split(/\r\n?|\n/).length && !/<!--/.test(text);
  const fits = read.every(
    (part) => part.length <= MOST && part.every(({ length }) => length <= LONG),
  );
  const said = (part: string[]) => {
    const kept = part.slice(0, MOST).map((one) => cutTo(plainly(one.slice(0, READ), clone), LONG));
    return part.length > MOST ? [...kept, "…"] : kept;
  };
  return {
    ...{ changes: said(parts.changes), breaks: said(parts.breaks), proof: said(parts.proof) },
    ...(!(all && fits && !HIDES.test(text)) && { whole: handedText(text, clone, WHOLE) }),
  };
}

/** What a plan's file holds for the user, or why it is no plan they can okay. */
export function readPlan(
  text: string | null,
  clone: string,
): { words: PlanWords | null; why?: string } {
  const words = text === null ? null : planWords(text, clone);
  // Also as the user would read it: markup can break a key up.
  const secret =
    findSecret(text ?? "") ??
    findSecret(
      Object.values(words ?? {})
        .flat()
        .join("\n"),
    );
  if (secret) return { words: null, why: `its plan holds what looks like a secret: ${secret}` };
  return { words };
}
