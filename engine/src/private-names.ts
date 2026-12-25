// The last guard between two repos: nothing the engine sends GitHub for one, a commit, a pull request, an
// issue, a comment or a label, may name another one of the user's that GitHub doesn't show as public. It
// catches the name, `owner/name` however it is written, and not code or words copied without it: what keeps
// those apart is that no agent on one repo can read another's folders (kept-places.ts).
import { readFile } from "node:fs/promises";
import { asShown, type Had } from "./conductor/secrets.ts";
import type { Gh } from "./gh.ts";
import { type Repos, sameRepo } from "./repos.ts";

/** What it finds, in the words a refusal uses. It never says the name: a run's reason tells its next agent. */
export const NAMED = "another of your repos, one that GitHub doesn't show as public";

/** What of a text may not go out, as NAMED, but for a name that `had`, the same file as it is there already, holds. */
export type NameCheck = (text: string, had?: Had) => Promise<string | null>;

/** The check of what goes to `repo`; null when there is no other repo it could name. Throws for odd settings. */
export type Apart = (repo: string) => Promise<NameCheck | null>;

/**
 * What a name follows: no letter, digit or dash, which would make it another's, but for the last one of what an
 * address (`%2F`), JSON (`\n`) or a colour code without its ESC (`[32m`) writes for something else.
 */
const START = String.raw`(?:^|[^a-z0-9-]|%[0-9a-f]{2}|\\(?:[nrt]|u00[0-2][0-9a-f]|x[0-2][0-9a-f])|\[[\d;]{0,16}m)`;
/** What may stand around either part of a name in Markdown and HTML: spaces, quotes, stars, a tag. */
const AROUND = String.raw`(?:[ \t\x60*"']|</?[a-z]{1,8}>){0,3}`;
/** A slash as it is, or as an address, JSON, source or HTML writes it. */
const ONE = String.raw`(?:\\{0,4}/|%(?:25){0,3}2f|\\{1,4}(?:u00|x)2f|&#0{0,4}47;|&#x0{0,4}2f;|&sol;)`;
/** Between an owner and a name. */
const SLASH = `${AROUND}${ONE}{1,3}${AROUND}`;

/** Where a name ends: a dot may be a sentence's, or before `git`, so what follows one doesn't make it another's. */
const END = "(?![a-z0-9]|[_-][a-z0-9])";
const literal = (text: string) => text.replace(/[.-]/g, "\\$&");

/** Whether a text names the repo: not one whose name only begins or ends like it, nor `target`, which may. */
function namesIt(repo: string, target: string): (text: string) => boolean {
  const [owner = "", name = ""] = repo.split("/").map(literal);
  const longer = target.toLowerCase().startsWith(`${repo.toLowerCase()}.`);
  const but = longer ? `(?!${literal(target.slice(repo.length))}${END})` : "";
  const named = new RegExp(`${START}${owner}${SLASH}${name}${but}${END}`, "i");
  return (text) => named.test(text) || named.test(asShown(text));
}

/** Whether GitHub says that anyone can read it. Any other answer, or none, counts as no. */
const isPublic = (gh: Gh, repo: string): Promise<boolean> =>
  gh(["api", `repos/${repo}`, "--jq", ".visibility"]).then(
    (said) => said.trim() === "public",
    () => false,
  );

/**
 * The guard, by the repos there are now. One that is off counts as well: it is no less private for that. `gh` is
 * asked whether a repo is public only once a text names it.
 */
export function apart(gh: Gh, repos: () => Promise<Repos>): Apart {
  return async (target) => {
    const { own, others } = await repos();
    const all = [own, ...others.map((one) => one.repo)].filter((one) => !sameRepo(one, target));
    if (!all.length) return null;
    const looks = all.map((repo) => ({ repo, named: namesIt(repo, target) }));
    const seen = new Map<string, Promise<boolean>>();
    const open = (repo: string) => {
      const said = seen.get(repo) ?? isPublic(gh, repo);
      seen.set(repo, said);
      return said;
    };
    return async (text, had = null) => {
      const there = [had ?? []].flat();
      for (const { repo, named } of looks) {
        if (named(text) && !there.some(named) && !(await open(repo))) return NAMED;
      }
      return null;
    };
  };
}

/** What a run asks of its pull request, as a refusal calls it. */
export const OF_PR = "its PR's title or body";

/** Thrown for a text that names a repo it may not, however often it is sent. */
export class NamesOther extends Error {}

/** Throws when `text`, called `what`, names a repo that it may not. */
export async function refuseNames(check: NameCheck | null, what: string, text: string) {
  const named = await check?.(text);
  if (named) throw new NamesOther(`${what} names ${named}, so nothing was sent to GitHub`);
}

/** gh commands that only read, by their first two words. Any other counts as one that writes. */
const READS =
  /^(?:(?:pr|issue|label|run|repo|release|workflow) (?:view|list|diff|checks|download|status)|search \S+|auth status)$/;
/** What has `gh api` send something: it then POSTs unless it is told otherwise. */
const SENDS = /^(?:-[fF]|--(?:raw-)?field|--input)(?:=|$)/;

function reads(args: string[]): boolean {
  if (args[0] !== "api") return READS.test(args.slice(0, 2).join(" "));
  const at = args.findIndex((arg) => /^(?:-X|--method)$/.test(arg));
  const method = at < 0 ? null : args[at + 1];
  if (args.some((arg) => /^(?:-X.|--method=)/.test(arg))) return false;
  return method ? /^get$/i.test(method) : !args.some((arg) => SENDS.test(arg));
}

/** The repo in the path of a `gh api` call, and what is after it. */
const PATH = /^\/?repos\/([^/]+\/[^/?]+)(.*)$/s;

/** The repo a call is about, and its words: every argument that doesn't say which repo that is. */
function parted(args: string[]): { target: string | null; words: string[] } {
  if (args[0] === "api") {
    const at = args.findIndex((arg) => PATH.test(arg));
    const [, target = null, rest = ""] = PATH.exec(args[at] ?? "") ?? [];
    return { target, words: args.map((arg, i) => (i === at ? rest : arg)) };
  }
  const flag = args.findIndex((arg) => arg === "-R" || arg === "--repo");
  if (flag < 0) return { target: null, words: args };
  return { target: args[flag + 1] ?? null, words: args.toSpliced(flag, 2) };
}

/** What is in each file a call sends: `--body-file <file>`, `--input <file>` and `-F name=@file`. */
async function filesOf(args: string[]): Promise<string[]> {
  const files = args.flatMap((arg, i) => {
    if (/^(?:--body-file|--input|--notes-file|-F)$/.test(args[i - 1] ?? "") && !arg.includes("="))
      return [arg];
    const [, file] =
      /^(?:--(?:body-file|input|notes-file)=|(?:--field=)?[\w[\].-]+=@)(.+)$/s.exec(arg) ?? [];
    return file ? [file] : [];
  });
  return Promise.all(files.map((file) => readFile(file, "latin1").catch(() => "")));
}

/** This gh, refusing any call that writes to one repo and names another that may be private. */
export function guarded(gh: Gh, check: Apart): Gh {
  return async (args, ...rest) => {
    if (!reads(args)) {
      const { target, words } = parted(args);
      const text = [...words, ...(await filesOf(args))].join("\n");
      await refuseNames(
        await check(target ?? ""),
        `what gh ${args.slice(0, 2).join(" ")} was to send`,
        text,
      );
    }
    return gh(args, ...rest);
  };
}
