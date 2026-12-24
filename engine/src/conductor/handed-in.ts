// What a worker hands in besides its PR, as the engine keeps it: why its ticket can't be done, and the
// other problems it spotted. Untrusted text that the user reads and that may become a public issue, so
// plain, length capped, with no path of this Mac and nothing that looks like a secret.
import { homedir } from "node:os";
import { BLOCK, plain } from "../review/plain.ts";
import { noPaths } from "./review-words.ts";
import { findSecret } from "./secrets.ts";

/** A problem a worker spotted outside its ticket, for a draft ticket. */
export interface Draft {
  title: string;
  body: string;
}

/** The most of a run's list that is kept. */
export const MOST_DRAFTS = 50;

/** `text` with `~` for the home folder, whose name can hold a space, where noPaths ends a path. */
function noHome(text: string): string {
  const home = homedir();
  if (home.length < 2) return text;
  const here = new RegExp(`${home.replace(/[^\w/]/g, "\\$&")}(?![\\w-])`, "g");
  return text.replace(here, "~");
}

/** `text` with a file in the run's folder by its path in the repo, and no home folder. */
export const inRepo = (text: string, clone: string) => noHome(text.replaceAll(`${clone}/`, ""));

/** `text` for the user; `clone` is the run's folder, so a file in it keeps its path in the repo. */
export function handedText(text: string, clone: string, max = BLOCK): string {
  const secret = findSecret(text);
  if (secret) return `(left out: it holds what looks like ${secret})`;
  return noPaths(plain(inRepo(text, clone), max, true)).trim();
}

/** Why a ticket can't be done, as its worker says it; a fixed sentence when that holds no word. */
export function problemText(text: string, clone: string): string {
  const said = handedText(text, clone);
  return /[\p{L}\p{N}]/u.test(said) ? said : "It didn't say what is wrong.";
}

/**
 * The problems in a drafts file: one per `## ` heading, its title, with what follows as its body. What
 * comes before the first heading is an introduction; a file with no heading is one problem, titled by
 * its first line.
 */
export function readDrafts(text: string, clone: string): Draft[] {
  const [before = "", ...found] = text.replace(/\r\n?/g, "\n").split(/^##[ \t]+/m);
  const parts = found.length ? found : [before.trim().replace(/^(?:#|[-*])[ \t]+/, "")];
  return parts.flatMap((part) => {
    const [title = "", ...rest] = part.split("\n");
    const draft = {
      title: plain(handedText(title, clone)),
      body: handedText(rest.join("\n"), clone),
    };
    return draft.title || draft.body ? [draft] : [];
  });
}
