// Whether the existing tests a finished PR changes are the ones the user okayed: those their ticket names
// (named-tests.ts), in the text they approved. This only says which they are: the `tests-approved` label
// stays the user's. See docs/architecture.md, "Merging by itself".
import { protectedChanges } from "../../../ci/test-guard.ts";
import type { EvidencePage, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { MOST_SHOWN, namedTests } from "./named-tests.ts";
import { type ChangedFile, MOST_FILES } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** Every page of a list GitHub gives of a PR. */
export const listed = async <T>(gh: Gh, path: string): Promise<T[]> =>
  (JSON.parse(await gh(["api", "--paginate", "--slurp", `${path}?per_page=100`])) as T[][]).flat();

/** git's letter for how GitHub says a file changed; any other is a change of its kind (`T`). */
const LETTER: Record<string, string> = {
  added: "A",
  modified: "M",
  removed: "D",
  renamed: "R100",
  copied: "C100",
};
const letterOf = ({ status }: ChangedFile) => LETTER[status] ?? "T";

/** A PR's files as `git diff --name-status -z` lists them, which is what the guard's rule reads. */
const nameStatus = (files: ChangedFile[]) =>
  files
    .map((file) => {
      const { filename, previous_filename = filename } = file;
      const letter = letterOf(file);
      const paths = /^[RC]/.test(letter) ? [previous_filename, filename] : [filename];
      return `${[letter, ...paths].join("\0")}\0`;
    })
    .join("");

/** What a PR does to a file, by git's letter for it. A yes to a named test covers only "changes". */
const DOES = {
  D: "deletes",
  R: "renames",
  T: "changes the kind of",
  A: "adds",
  M: "changes",
} as const;

export interface Guarded {
  path: string;
  did: (typeof DOES)[keyof typeof DOES];
}

/**
 * A PR's files that need the user's approval, by the guard's own rule, and what it does to each: the
 * existing tests and checks it changes, renames or deletes, and the few files that need it even when
 * new. A rename counts by each of its names that would need it alone. `baseFiles` are all the files of
 * the branch it goes into: a new one that differs from one of them only in case may take its place.
 */
export function guardedFiles(files: ChangedFile[], baseFiles: string[]): Guarded[] {
  const rule = (list: string) => protectedChanges(list, baseFiles);
  return rule(nameStatus(files)).flatMap(({ status, paths: [from = "", to] }): Guarded[] => {
    if (to === undefined) return [{ path: from, did: DOES[status as keyof typeof DOES] }];
    if (status.startsWith("C")) return [{ path: to, did: DOES.A }];
    return rule(`D\0${from}\0A\0${to}\0`).map((one) => ({
      path: one.paths[0] ?? "",
      did: one.status === "D" ? DOES.R : DOES.A,
    }));
  });
}

/** Every file of a branch, or null when GitHub doesn't give them all. */
async function filesOn(gh: Gh, repo: string, branch: string): Promise<string[] | null> {
  try {
    const at = `repos/${repo}/git/trees/${encodeURIComponent(branch)}?recursive=1`;
    const { tree, truncated } = JSON.parse(await gh(["api", at])) as {
      tree: { path: string; type: string }[];
      truncated: boolean;
    };
    return truncated ? null : tree.flatMap(({ path, type }) => (type === "tree" ? [] : [path]));
  } catch {
    return null;
  }
}

export interface GuardedChanges {
  guarded: Guarded[];
  /** Nothing GitHub left out could make for more of them. */
  all: boolean;
}

/** `guardedFiles` of a PR into `base`, whose files are read only when the PR brings new names. */
export async function guardedChanges(
  gh: Gh,
  repo: string,
  base: string | null,
  files: ChangedFile[],
): Promise<GuardedChanges> {
  const names = files.some((file) => /^[ARC]/.test(letterOf(file)));
  const known = names ? base && (await filesOn(gh, repo, base)) : [];
  return {
    guarded: guardedFiles(files, known || []),
    all: Array.isArray(known) && files.length < MOST_FILES,
  };
}

const MOST_NAMED = 10;
function list(guarded: Guarded[]): string {
  const shown = guarded.slice(0, MOST_NAMED).map(({ path }) => plain(path, MOST_SHOWN));
  const more = guarded.length - shown.length;
  return `${shown.join(", ")}${more ? ` and ${more} more` : ""}`;
}

const both = new Intl.ListFormat("en", { type: "conjunction" });

/** What of a PR's changes the user didn't okay: naming a test okays a change to what is in it, never its end. */
export function unokayed({ guarded }: GuardedChanges, approved: string | null | undefined) {
  const named = new Set(namedTests(approved));
  return guarded.filter(({ path, did }) => did !== DOES.M || !named.has(path));
}

/**
 * What a PR that does this needs the user for: what they didn't okay on the ticket as they approved it,
 * or that they okayed it all.
 */
export function testsWhy(changes: GuardedChanges, approved: string | null | undefined): string {
  const { guarded, all } = changes;
  const other = unokayed(changes, approved);
  if (other.length) {
    const byVerb = Map.groupBy(other, ({ did }) => did);
    const does = [...byVerb].map(([did, those]) => `${did} ${list(those)}`);
    return `it ${both.format(does)}, which you didn't okay on its ticket and only you may approve`;
  }
  const okayed = `existing tests you okayed on its ticket (${list(guarded)})`;
  if (all) return `it changes only ${okayed}`;
  return `it changes ${okayed}, but iStack couldn't check whether it changes others`;
}

/** That, as the done check's notes keep it, for a PR whose guard asks for the user's label. */
export async function testsNote(
  store: TicketStore,
  gh: Gh,
  { repo, number, base = null }: TicketKey & { base?: string | null },
  { guard, pr }: EvidencePage,
): Promise<string[]> {
  if (guard.state !== "needs-label") return [];
  const approved = store.approvedBody(repo, number)?.text;
  const files = await listed<ChangedFile>(gh, `repos/${repo}/pulls/${pr.number}/files`);
  if (files.length >= MOST_FILES) return []; // GitHub cuts that list short
  const changes = await guardedChanges(gh, repo, base, files);
  return changes.guarded.length ? [testsWhy(changes, approved)] : [];
}
