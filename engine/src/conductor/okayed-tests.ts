// Whether the existing tests a finished PR changes are the ones the user okayed: those their ticket names
// (named-tests.ts), in the text they approved. This only says which they are: the `tests-approved` label
// stays the user's. See docs/architecture.md, "Merging by itself".
import { isProse, letterOf, nameStatus, silencersIn } from "../../../ci/check-files.ts";
import { protectedChanges } from "../../../ci/test-guard.ts";
import type { EvidencePage, TicketKey } from "../api.ts";
import { type Gh, listed } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { MOST_SHOWN, namedTests } from "./named-tests.ts";
import { type ChangedFile, MOST_FILES } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** What a PR does to a file, by git's letter for it. A yes to a named test covers only "changes". */
const DOES = {
  D: "deletes",
  R: "renames",
  T: "changes the kind of",
  A: "adds",
  M: "changes",
  S: "adds what can silence a check to",
} as const;

export interface Guarded {
  path: string;
  did: (typeof DOES)[keyof typeof DOES];
  /** Only for its new lines that can silence a check: the guard doesn't hold the file. */
  lines_only?: true;
}

/**
 * A PR's files that need the user's approval, by the guard's own rule, and what it does to each: the
 * existing tests and checks it changes, renames or deletes, the few files that need it even when new,
 * and any but Markdown to which it adds a line that can silence a check. A rename counts by each of its
 * names that would need it alone. `baseFiles` are all the files of the branch it goes into: a new one
 * that differs from one of them only in case may take its place.
 */
export function guardedFiles(files: ChangedFile[], baseFiles: string[]): Guarded[] {
  const rule = (list: string) => protectedChanges(list, baseFiles);
  const held = rule(nameStatus(files)).flatMap(({ status, paths: [from = "", to] }) => {
    if (to === undefined) return [{ path: from, did: DOES[status as keyof typeof DOES] }];
    if (status.startsWith("C")) return [{ path: to, did: DOES.A }];
    return rule(`D\0${from}\0A\0${to}\0`).map((one) => ({
      path: one.paths[0] ?? "",
      did: one.status === "D" ? DOES.R : DOES.A,
    }));
  });
  const silencing = new Set(files.filter(silences).map(({ filename }) => filename));
  const others = [...silencing].filter((path) => !held.some((one) => one.path === path));
  return [
    ...held.map(({ path, did }) => ({
      ...{ path, did: did === DOES.M && silencing.has(path) ? DOES.S : did },
    })),
    ...others.map((path) => ({ path, did: DOES.S, lines_only: true as const })),
  ];
}

/** Whether a file gets a line that can silence a check, or was Markdown until now, where one silenced
 * nothing: GitHub doesn't show what a file that only moved has in it. */
const silences = ({ filename, previous_filename = filename, patch = "" }: ChangedFile) =>
  !isProse(filename) && (isProse(previous_filename) || silencersIn(patch).length > 0);

/** The files a PR changes, as GitHub lists them. */
export const changedFiles = (gh: Gh, repo: string, pr: number) =>
  listed<ChangedFile>(gh, `repos/${repo}/pulls/${pr}/files`);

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
  const files = await changedFiles(gh, repo, pr.number);
  if (files.length >= MOST_FILES) return []; // GitHub cuts that list short
  const changes = await guardedChanges(gh, repo, base, files);
  return changes.guarded.length ? [testsWhy(changes, approved)] : [];
}
