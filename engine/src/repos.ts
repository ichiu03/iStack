// Which repos iStack works on: its own, named in the public `.istack/agents.yaml`, and any other by a line
// `repo.<owner>/<name>=on` in the user's settings file, which is on this Mac only. Read here and nowhere
// else. Another repo's name is never written into iStack's own. See docs/architecture.md, "More than one repo".
import { readLines } from "./lines.ts";
import { readRepo, registryPath } from "./registry.ts";

/** Asks why nothing new starts on a repo now, a sentence with no end stop; null while work may start there. */
export type Holds = () => Promise<string | null>;

export interface Repos {
  /** iStack's own, as the registry names it. */
  own: string;
  /** Every other one the settings name, on or off, each once and as it was last written. */
  others: { repo: string; on: boolean }[];
}

/** GitHub's own rules for a name: an owner of letters, digits and dashes, a repo of those, dots and `_`. */
const NAME = /^[a-z0-9][a-z0-9_-]{0,38}\/(?!\.{1,2}$)[\w.-]{1,100}$/i;

/** Whether two names are one repo: GitHub tells no difference by case. */
export const sameRepo = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/**
 * Whether a repo is iStack's own, by the engine's registry: its rules are the files the engine was built with.
 * Any other goes by its own, on or off. ISTACK_OWN_REPO, for tests, names another in its place.
 */
export async function isOwnRepo(repo: string): Promise<boolean> {
  const { ISTACK_OWN_REPO: own, ISTACK_REGISTRY: registry } = process.env;
  return sameRepo(repo, own || (await readRepo(registry || registryPath(import.meta.dirname))));
}

/** Thrown for a line, or a file, that can't be read. Nobody's work is at fault: an engine that meets it only waits. */
export class OddSettings extends Error {}

/** What any line about a repo begins with, however it is mistyped after that; one behind a `#` says nothing. */
const ABOUT = /^[^a-z0-9#]*repo/i;

/** What a `repo.` line says, or what is wrong with it, for `line N of the settings file …`. */
function readLine(line: string): { repo: string; on: boolean } | string {
  const [, repo = "", value = ""] = /^repo\.([^=]*)=?(.*)$/.exec(line) ?? [];
  if (!NAME.test(repo) || /\.git$/i.test(repo)) return "names no GitHub repo";
  if (value !== "on" && value !== "off") return "turns its repo neither on nor off";
  return { repo, on: value === "on" };
}

/**
 * The repos the settings and iStack's own name come to; of two lines for one repo the last counts, and one
 * for iStack's own is nothing. Throws for an odd line, so that nothing goes on as if it weren't there: it may
 * be the private repo that everything else is kept from. It says which line, and not what is in it: a run's
 * reason tells its next agent, whose repo may be a public one.
 */
export async function readRepos(settingsFile: string, own: string): Promise<Repos> {
  const others = new Map<string, { repo: string; on: boolean }>();
  const lines = await readLines(settingsFile).catch((error: NodeJS.ErrnoException) => {
    throw new OddSettings(`the settings file can't be read (${error.code})`);
  });
  for (const [index, raw] of lines.entries()) {
    if (!ABOUT.test(raw)) continue;
    const line = readLine(raw.trimEnd());
    if (typeof line === "string") {
      throw new OddSettings(
        `line ${index + 1} of the settings file ${line}: one for another repo reads repo.<owner>/<name>=on, or =off`,
      );
    }
    if (!sameRepo(line.repo, own)) others.set(line.repo.toLowerCase(), line);
  }
  return { own, others: [...others.values()] };
}

/** The same, with iStack's own name read from its registry. */
export const reposOf = async (settingsFile: string, registryFile: string): Promise<Repos> =>
  readRepos(settingsFile, await readRepo(registryFile));

/**
 * Where a repo is fetched from by ISTACK_REMOTE_URL, which is for tests: `{repo}` in it stands for the repo's
 * name, and without that all repos are fetched from one place. Undefined for GitHub.
 */
export function remoteUrl(env: NodeJS.ProcessEnv): ((repo: string) => string) | undefined {
  const { ISTACK_REMOTE_URL: url } = env;
  return url ? (repo) => url.replaceAll("{repo}", repo) : undefined;
}

/** The repo a command is about: iStack's own, or the one of its `--repo`, which must be on. */
export function askedRepo(repos: Repos, asked: string | undefined): string {
  const repo = asked ? reposOn(repos).find((one) => sameRepo(one, asked)) : repos.own;
  if (!repo) throw new Error(`--repo must be one iStack is on for, not ${asked}`);
  return repo;
}

/** The same, by the files; iStack's own needs no settings, so a line there that is wrong doesn't keep it. */
export const repoFor = async (settingsFile: string, registryFile: string, asked?: string) =>
  asked ? askedRepo(await reposOf(settingsFile, registryFile), asked) : readRepo(registryFile);

/** The repos that are on, iStack's own first. */
export const reposOn = ({ own, others }: Repos): string[] => [
  own,
  ...others.filter(({ on }) => on).map(({ repo }) => repo),
];
