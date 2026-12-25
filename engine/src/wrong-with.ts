// What is wrong with a repo itself, as GitHub has it: asked before iStack works on one beside its own
// (other-repos.ts), and when a step there fails, so that a repo GitHub refuses costs its tickets no try. See
// docs/architecture.md, "More than one repo".
import { isOutside } from "./conductor/outside.ts";
import type { Gh } from "./gh.ts";
import { isOwnRepo } from "./repos.ts";

/** Whether gh's failure is GitHub's own answer about the repo with one of these: a limit on asking says a 403 too. */
function answered(error: unknown, ...codes: number[]): boolean {
  const { message } = error as Error;
  return !/rate limit/i.test(message) && codes.some((code) => message.includes(`HTTP ${code}`));
}

interface Seen {
  full_name?: string;
  permissions?: { push?: boolean };
}

/**
 * What is wrong with a repo that iStack can't work on, a sentence with no end stop; null for one it can.
 * Throws when GitHub can't be asked, which says nothing of the repo. `written` is its name as the settings have it:
 * GitHub answers to another case, or to the name from before it was renamed, but its own records then never match.
 */
export async function wrongWith(gh: Gh, repo: string, written?: string): Promise<string | null> {
  const ask = (path: string) => gh(["api", `repos/${repo}${path}`]);
  const unless =
    (words: string, ...codes: number[]) =>
    (error: unknown) => {
      if (answered(error, ...codes)) return words;
      throw error;
    };
  const seen = await ask("").then(
    (text) => {
      const { full_name, permissions } = JSON.parse(text) as Seen;
      if (written && full_name && full_name !== written)
        return `GitHub calls it ${full_name}: write it so in the settings file`;
      return permissions?.push === false
        ? `GitHub lets this Mac's login read ${repo} but not change it`
        : null;
    },
    unless(
      `GitHub doesn't show ${repo} to this Mac's login: check its name in the settings file, and that the login may open it`,
      ...[403, 404, 451],
    ),
  );
  if (seen) return seen;
  const empty = await ask("/commits?per_page=1").then(
    () => null,
    unless(`${repo} is empty: it needs a first commit before iStack can work on it`, 409),
  );
  if (empty) return empty;
  return ask("/contents/pnpm-lock.yaml").then(
    () => null,
    unless(
      `${repo} has no pnpm-lock.yaml at its top, which iStack installs its packages from: add one first`,
      404,
    ),
  );
}

/**
 * Whether something is wrong with the repo of a step that failed. iStack's own isn't asked about. Goes by GitHub's
 * answer alone, so it may follow an error that holds an agent's words, which isOutside must never read.
 */
export async function isWrongNow(gh: Gh, repo: string): Promise<boolean> {
  if (await isOwnRepo(repo)) return false;
  return wrongWith(gh, repo).then((wrong) => wrong !== null, isOutside);
}

/** Whether a call of the engine's on a repo failed for a reason outside its ticket's work: what isOutside knows, or that. */
export const isOutsideOn = async (gh: Gh, repo: string, error: unknown): Promise<boolean> =>
  isOutside(error) || (await isWrongNow(gh, repo));
