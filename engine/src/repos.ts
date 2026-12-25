// Which repos iStack works on: its own, named in the public `.istack/agents.yaml`, and any other by a line
// `repo.<owner>/<name>=on` in the user's settings file, which is on this Mac only. Read here and nowhere
// else. Another repo's name is never written into iStack's own. See docs/architecture.md, "More than one repo".
import { readLines } from "./lines.ts";
import { readRepo } from "./registry.ts";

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

/** What a `repo.` line of the settings says; throws, in plain words, when it is no repo or no on or off. */
function readLine(line: string): { repo: string; on: boolean } {
  const [, repo = "", value = ""] = /^repo\.([^=]*)=?(.*)$/.exec(line) ?? [];
  const isRepo = NAME.test(repo) && !/\.git$/i.test(repo);
  if (isRepo && (value === "on" || value === "off")) return { repo, on: value === "on" };
  const fault = isRepo ? "turns it neither on nor off" : "names no GitHub repo";
  throw new Error(
    `the settings' line ${JSON.stringify(line)} ${fault}: one for another repo reads repo.<owner>/<name>=on, or =off`,
  );
}

/**
 * The repos the settings and iStack's own name come to; of two lines for one repo the last counts, and one
 * for iStack's own is nothing. Throws for an odd line, so that nothing goes on as if it weren't there: it may
 * be the private repo that everything else is kept from.
 */
export async function readRepos(settingsFile: string, own: string): Promise<Repos> {
  const others = new Map<string, { repo: string; on: boolean }>();
  for (const raw of await readLines(settingsFile)) {
    if (!/^\s*repo\./i.test(raw)) continue;
    const line = readLine(raw.trimEnd());
    if (!sameRepo(line.repo, own)) others.set(line.repo.toLowerCase(), line);
  }
  return { own, others: [...others.values()] };
}

/** The same, with iStack's own name read from its registry. */
export const reposOf = async (settingsFile: string, registryFile: string): Promise<Repos> =>
  readRepos(settingsFile, await readRepo(registryFile));

/** The repos that are on, iStack's own first. */
export const reposOn = ({ own, others }: Repos): string[] => [
  own,
  ...others.filter(({ on }) => on).map(({ repo }) => repo),
];
