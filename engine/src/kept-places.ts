// Where the engine keeps what is of one repo or another, for denying it: which of it no agent may read, and
// which a run may not, of repos that aren't its own. Named one by one, on top of the rule that shuts the whole
// home folder (claude-worker.ts, review/claude.ts). See docs/architecture.md, "More than one repo".
import { readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Attempt } from "./api.ts";
import { type Repos, sameRepo } from "./repos.ts";

/** The engine's own files, wherever the environment puts each. */
export interface OwnFiles {
  ticketsFile: string;
  settingsFile: string;
  ledgerFile: string;
}

const beside = (file: string, names: string[]) => names.map((name) => join(dirname(file), name));

/** What is there for calls and of rough versions, beside the settings: a run is given a copy of its own. */
export const callPlaces = (settingsFile: string): string[] =>
  beside(settingsFile, [
    ...["rough", "rough-asked", "calls", "agent-drafts.md", "rough.md", "call-checkout"],
  ]);

/**
 * All of it but the room a check is made in: for Alfred and the checking agents, which are handed copies of
 * what they need, outside every one of these.
 */
export const everyPlace = ({ ticketsFile, settingsFile, ledgerFile }: OwnFiles): string[] => [
  ...[settingsFile, ledgerFile, ticketsFile, `${ticketsFile}-wal`, `${ticketsFile}-shm`],
  ...beside(ticketsFile, ["mirrors", "work", "runs", "proofs"]),
  ...beside(ticketsFile, ["conversations", "cloud", "evidence"]),
  ...callPlaces(settingsFile),
];

/** What is in `dir`, whole, but for the entry `name`, whatever its case. */
async function allBut(dir: string, name: string): Promise<string[]> {
  const there = await readdir(dir).catch(() => []);
  return there
    .filter((one) => one.toLowerCase() !== name.toLowerCase())
    .map((one) => join(dir, one));
}

/** The folders of other repos than `repo` in `root`, which has one `<owner>/<name>` for each. */
async function othersIn(root: string, repo: string, known: string[]): Promise<string[]> {
  const [owner = "", name = ""] = repo.split("/");
  const named = known.filter((one) => !sameRepo(one, repo)).map((one) => join(root, one));
  const found = [...(await allBut(root, owner)), ...(await allBut(join(root, owner), name))];
  return [...new Set([...named, ...found])];
}

/**
 * What a run may not read of other repos', by name: the clones and logs of each that has any, on or off, and of
 * each the settings name, whose first run may start while this one goes on (`work/` and `runs/` whole would
 * shut out its own too), and all there is for calls. Nothing where there is no other repo.
 */
export async function othersPlaces(
  { repo, worktree, log }: Pick<Attempt, "repo" | "worktree" | "log">,
  settingsFile: string,
  { own, others }: Repos,
): Promise<string[]> {
  const known = others.length ? [own, ...others.map((one) => one.repo)] : [];
  // Each is in `<root>/<owner>/<name>/` (dispatch.ts).
  const roots = [worktree, log].flatMap((path) => {
    const of = dirname(path);
    const named = `${basename(dirname(of))}/${basename(of)}`;
    return sameRepo(named, repo) ? [dirname(dirname(of))] : [];
  });
  const found = (await Promise.all(roots.map((root) => othersIn(root, repo, known)))).flat();
  return found.length ? [...callPlaces(settingsFile), ...found] : [];
}
