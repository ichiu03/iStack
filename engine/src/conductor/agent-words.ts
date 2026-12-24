// What an agent says to the user, in a plan or a question of taste, made plain: sentences with no
// markup, no paths and no logins. Still untrusted: the window shows it only as text, and as the agent's
// own words.
import type { PlanWords } from "../api.ts";
import { plainly } from "../review/prose.ts";
import { inRepo } from "./handed-in.ts";
import { noPaths } from "./review-words.ts";

/** The most paragraphs of one part that are kept, and the length each is cut to. */
const MOST = 40;
const LONG = 600;

/** A web address: `plainly` takes it out whole. */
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

/** An email address, or `@login`; the `@scope` of a package's name is none. */
const EMAIL = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,5}/g;
const LOGIN = /(?<![\w@])@[a-z\d](?:[a-z\d-]{0,38})(?![\w@/-])/gi;
const noLogins = (text: string) =>
  text.replace(EMAIL, "an email address").replace(LOGIN, "someone on GitHub");

/** The first of these sections of an agent's file, as plain paragraphs. */
export function agentWords(text: string, headings: string[], clone: string): string[] {
  const safe = noFolders(noPaths(inRepo(text, clone)));
  const said = plainly(safe, headings).map((one) => {
    const bare = noLogins(one);
    return bare.length > LONG ? `${bare.slice(0, LONG - 1)}…` : bare;
  });
  return said.length > MOST ? [...said.slice(0, MOST), "…"] : said;
}

/** One line of an agent's own words, plain, cut to `most` characters. */
export function agentLine(text: string, clone: string, most: number): string {
  // As an item under a heading, what it begins with is read as words.
  const [said = ""] = agentWords(`## Said\n- ${text.replace(/\s+/g, " ")}`, ["## Said"], clone);
  return said.length > most ? `${said.slice(0, most - 1)}…` : said;
}

/** The headings of a plan's parts, as its agent is asked to write them. */
export const PLAN_PARTS: Record<keyof PlanWords, string> = {
  changes: "## What will change",
  breaks: "## What could break",
  proof: "## How it will be proven",
};

/** A plan's three parts; null when none of them holds a word. */
export function planWords(text: string, clone: string): PlanWords | null {
  const part = (heading: string) => agentWords(text, [heading], clone);
  const words = {
    changes: part(PLAN_PARTS.changes),
    breaks: part(PLAN_PARTS.breaks),
    proof: part(PLAN_PARTS.proof),
  };
  const said = Object.values(words).flat().join("");
  return /[\p{L}\p{N}]/u.test(said) ? words : null;
}
