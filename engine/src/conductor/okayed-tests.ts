// Whether the existing tests a finished PR changes are the ones the user okayed: those their ticket names
// (named-tests.ts), in the text they approved. This only says which they are: the `tests-approved` label
// stays the user's. See docs/architecture.md, "Merging by itself".
import {
  isProse,
  leavesChecks,
  letterOf,
  nameStatus,
  silencersIn,
} from "../../../ci/check-files.ts";
import { protectedChanges } from "../../../ci/test-guard.ts";
import type { EvidencePage, TicketKey } from "../api.ts";
import { type Gh, listed } from "../gh.ts";
import { isOwnRepo } from "../registry.ts";
import { plain } from "../review/plain.ts";
import { MOST_SHOWN, namedTests } from "./named-tests.ts";
import { type ChangedFile, EMPTY, isCut, MOST_FILES } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** What a PR does to a file, by git's letter for it. A yes to a named test covers only "changes". */
const DOES = {
  D: "deletes",
  R: "renames",
  T: "changes the kind of",
  A: "adds",
  M: "changes",
  S: "adds what can silence a check to",
  U: "changes what GitHub doesn't show of",
  L: "brings in a link at",
  O: "adds code that lint, the types or the duplicate check pass over in",
} as const;

export interface Guarded {
  path: string;
  did: (typeof DOES)[keyof typeof DOES];
  /** Only for its lines that silence a check: the guard doesn't hold the file. */
  lines_only?: true;
  /** It is a link in the PR. */
  link?: true;
  /** It is no file the guard holds, whatever is changed in it: no test or check. */
  other?: true;
}

/** Whether a PR changes more in a file than GitHub shows. GitHub always counts the lines. */
export function isUnseen(file: ChangedFile): boolean {
  const { status, patch, changes, sha } = file;
  if (changes === undefined || status === "removed") return false;
  if (patch === undefined) return changes > 0 || (status !== "renamed" && sha !== EMPTY);
  return isCut(file);
}

/**
 * A PR's files that need the user's approval, by the guard's own rule, and what it does to each: the
 * existing tests and checks it changes, renames or deletes, the few files that need it even when new,
 * any but Markdown in which it silences a check, the `links` it brings in, and code it puts where lint
 * and the duplicate check don't look. A rename counts by each of its names that would need it alone.
 * `baseFiles` are all the files of the branch it goes into: a new one that differs from one of them only
 * in case may take its place. `isOwn` is false for a repo that isn't iStack's.
 */
export function guardedFiles(
  files: ChangedFile[],
  baseFiles: string[],
  links: ReadonlySet<string> = new Set(),
  isOwn = true,
): Guarded[] {
  const rule = (list: string) => protectedChanges(list, baseFiles);
  const held = rule(nameStatus(files)).flatMap(({ status, paths: [from = "", to] }) => {
    if (to === undefined) return [{ path: from, did: DOES[status as keyof typeof DOES] }];
    if (status.startsWith("C")) return [{ path: to, did: DOES.A }];
    return rule(`D\0${from}\0A\0${to}\0`).map((one) => ({
      path: one.paths[0] ?? "",
      did: one.status === "D" ? DOES.R : DOES.A,
    }));
  });
  const byName = new Map(files.map((file) => [file.filename, file]));
  const names = new Set(held.map(({ path }) => path));
  const others = files.filter(({ filename }) => !names.has(filename));
  return [
    ...held.map(({ path, did }) => {
      const file = byName.get(path);
      const instead = did === DOES.M && file && (silences(file) ? "S" : isUnseen(file) && "U");
      return { path, did: instead ? DOES[instead] : did, ...isLink(links, path) };
    }),
    ...others.flatMap((file): Guarded[] => {
      const { filename: path } = file;
      if (links.has(path)) return [{ path, did: DOES.L, link: true, other: true }];
      if (isAway(file, isOwn)) return [{ path, did: DOES.O, other: true }];
      return silences(file) ? [{ path, did: DOES.S, lines_only: true, other: true }] : [];
    }),
  ];
}

const isLink = (links: ReadonlySet<string>, path: string) =>
  links.has(path) ? { link: true as const } : {};

/** Whether a PR puts code where lint, the types or the duplicate check pass over it. */
export const isAway = (
  { filename, previous_filename: from, status }: ChangedFile,
  isOwn: boolean,
) =>
  /^(?:added|copied|renamed)$/.test(status) &&
  leavesChecks(filename, status === "renamed" ? from : undefined, isOwn);

/** Whether a file gets a line that silences a check, or loses one that ended that, or was Markdown until
 * now, where one silenced nothing: GitHub doesn't show what a file that only moved has in it. */
const silences = ({ filename, previous_filename = filename, patch = "", status }: ChangedFile) =>
  status !== "removed" &&
  !isProse(filename) &&
  (isProse(previous_filename) || silencersIn(patch).length > 0);

/** The files a PR changes, as GitHub lists them. */
export const changedFiles = (gh: Gh, repo: string, pr: number) =>
  listed<ChangedFile>(gh, `repos/${repo}/pulls/${pr}/files`);

/** Every file of a branch or commit with its mode, or null when GitHub doesn't give them all. */
async function filesOn(gh: Gh, repo: string, at: string) {
  try {
    const path = `repos/${repo}/git/trees/${encodeURIComponent(at)}?recursive=1`;
    const { tree, truncated } = JSON.parse(await gh(["api", path])) as {
      tree: { path: string; type: string; mode?: string }[];
      truncated: boolean;
    };
    return truncated ? null : tree.filter(({ type }) => type !== "tree");
  } catch {
    return null;
  }
}

/** A link's content is where it leads, with no line break at its end. GitHub's list of a PR's files says
 * nothing else of one. */
const mayBeLink = ({ status, patch }: ChangedFile) =>
  status !== "removed" && /(?:^|\n)\+[^\n]*\n\\ No newline at end of file$/.test(patch ?? "");

/** The links among a PR's files, asked for only when one looks as they do; null when GitHub can't say. */
async function linksIn(gh: Gh, repo: string, pr: number, files: ChangedFile[]) {
  if (!files.some(mayBeLink)) return new Set<string>();
  const changed = new Set(files.map(({ filename }) => filename));
  const all = await filesOn(gh, repo, `refs/pull/${pr}/head`);
  const links = all?.filter(({ path, mode }) => mode === "120000" && changed.has(path));
  return links ? new Set(links.map(({ path }) => path)) : null;
}

export interface GuardedChanges {
  guarded: Guarded[];
  /** Nothing GitHub left out could make for more of them. */
  all: boolean;
  /** Its repo isn't iStack's own, so where its checks look isn't known. */
  elsewhere?: true;
}

/** `guardedFiles` of a PR into `base`, whose files are read only when the PR brings new names. */
export async function guardedChanges(
  gh: Gh,
  { repo, pr, base }: { repo: string; pr: number; base: string | null },
  files: ChangedFile[],
): Promise<GuardedChanges> {
  const names = files.some((file) => /^[ARC]/.test(letterOf(file)));
  const [isOwn, known, links] = await Promise.all([
    isOwnRepo(repo),
    names ? base && filesOn(gh, repo, base) : [],
    linksIn(gh, repo, pr, files),
  ]);
  const paths = (known || []).map(({ path }) => path);
  return {
    guarded: guardedFiles(files, paths, links ?? undefined, isOwn),
    all: Array.isArray(known) && links !== null && files.length < MOST_FILES,
    ...(!isOwn && { elsewhere: true as const }),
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
  const changes = await guardedChanges(gh, { repo, base, pr: pr.number }, files);
  return changes.guarded.length ? [testsWhy(changes, approved)] : [];
}
