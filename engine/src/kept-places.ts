// Where the engine keeps what is of one repo or another, for denying it: which of it no agent may read, and
// which a run may not, of repos that aren't its own. On top of the rule that shuts the whole home folder
// (claude-worker.ts, review/claude.ts). See docs/architecture.md, "More than one repo".
import { readdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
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

/**
 * The temp folders of this Mac: every other run's, review's and Alfred's work is in one, copies of code too. As
 * they really are: a Mac's /tmp is a link, and with the link shut too nothing gets through it to its own folder.
 */
const temps = async (): Promise<string[]> => [
  ...new Set(await Promise.all([tmpdir(), "/tmp"].map((one) => realpath(one)))),
];

/** Those, for an agent with a shell that checks something or makes a rough version; none without another repo. */
export const othersTemps = async (repos: () => Promise<Repos>): Promise<string[]> =>
  (await repos()).others.length ? temps() : [];

/** Whether `root` has a folder of another repo than `repo`: each is in `<root>/<owner>/<name>/` (dispatch.ts). */
async function hasOthers(root: string, repo: string): Promise<boolean> {
  // Finder leaves the one of these in any folder that was looked at.
  const names = async (dir: string) =>
    (await readdir(dir).catch(() => [])).filter((one) => one !== ".DS_Store");
  const [owner = "", name = ""] = repo.split("/").map((one) => one.toLowerCase());
  const owners = await names(root);
  if (owners.some((one) => one.toLowerCase() !== owner)) return true;
  const theirs = (await Promise.all(owners.map((one) => names(join(root, one))))).flat();
  return theirs.some((one) => one.toLowerCase() !== name);
}

/**
 * What a run may not read of other repos': the folders of clones and of logs, all there is for calls, and every
 * temp folder, each whole. Its own places in them are let back in (letIn, claude-worker.ts). Never by a repo's
 * name, as Claude Code tells the agent what it may not read. Nothing where there is no other repo.
 */
export async function othersPlaces(
  { repo, worktree, log }: Pick<Attempt, "repo" | "worktree" | "log">,
  settingsFile: string,
  { others }: Repos,
): Promise<string[]> {
  const roots = [worktree, log].flatMap((path) => {
    const of = dirname(path);
    const named = `${basename(dirname(of))}/${basename(of)}`;
    return sameRepo(named, repo) ? [dirname(dirname(of))] : [];
  });
  const found = await Promise.all(roots.map((root) => hasOthers(root, repo)));
  if (!others.length && !found.includes(true)) return [];
  return [...callPlaces(settingsFile), ...roots, ...(await temps())];
}
