// The existing tests the user okayed changing: the ones their ticket's `**Changes tests:**` line names,
// in the text they approved. The worker is told them, and a finished PR is compared with them. This only
// says which they are: the `tests-approved` label stays the user's. See docs/architecture.md, "Merging
// by itself".
import { protectedChanges } from "../../../ci/test-guard.ts";
import type { EvidencePage, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { section } from "../review/markdown.ts";
import { plain } from "../review/plain.ts";
import { type ChangedFile, MOST_FILES } from "./risk.ts";
import type { TicketStore } from "./store.ts";

const LABEL = /^\*\*Changes tests:\*\*/;
/** Where its wrapped text ends: an empty line, or one that starts something else. */
const NEXT = /^\s*(?:$|\*\*|[-+*] |#)/;
/** A path from the repo's root, and why. */
const NAMED = /^`(?!\/)((?!(?:[^`\s]*\/)?\.{0,2}(?:\/|`))[^`\s]+)`: +\S/;

/**
 * The paths a ticket's line under Risk reason names, or none when any part of it can't be read, as
 * `file-drafts.sh` refuses it then: what the user may not have meant is never taken for okayed.
 */
export function namedTests(ticket: string | null | undefined): string[] {
  const under = section(ticket ?? "", "### Risk reason") ?? [];
  const at = under.findIndex((line) => LABEL.test(line));
  if (at < 0 || under.filter((line) => LABEL.test(line)).length > 1) return [];
  const after = under.slice(at + 1);
  const end = after.findIndex((line) => NEXT.test(line));
  const said = [under[at]?.replace(LABEL, ""), ...after.slice(0, end < 0 ? undefined : end)];
  const paths = said
    .join(" ")
    .trim()
    .split(/;\s+(?=`)/)
    .map((one) => NAMED.exec(one)?.[1]);
  return paths.every((path) => path !== undefined) ? paths : [];
}

/** What the worker's brief says of the tests that were there before it. */
export function testsRule(ticket: string): string {
  const named = namedTests(ticket).map((path) => `\`${plain(path, 200)}\``);
  const may = named.length
    ? `the user okayed changing only ${named.join(", ")}, for the reason the ticket gives.
  Every other one`
    : `the ticket names none to change, so every one`;
  return `- Existing tests, the ones already on the default branch: ${may} stays as it is: don't edit, rename
  or delete it. If the ticket can't be done without that, it is impossible as written: name the test
  and say why. New tests are yours to add.`;
}

/** Every page of a list GitHub gives of a PR. */
export const listed = async <T>(gh: Gh, path: string): Promise<T[]> =>
  (JSON.parse(await gh(["api", "--paginate", "--slurp", `${path}?per_page=100`])) as T[][]).flat();

/** git's letter for how GitHub says a file changed; any other is a change like any (`M`). */
const LETTER: Record<string, string> = {
  added: "A",
  removed: "D",
  renamed: "R100",
  copied: "C100",
};

/** A PR's files as `git diff --name-status -z` lists them, which is what the guard's rule reads. */
const nameStatus = (files: ChangedFile[]) =>
  files
    .map(({ filename, previous_filename, status }) => {
      const letter = LETTER[status] ?? "M";
      const paths = /^[RC]/.test(letter) ? [previous_filename ?? filename, filename] : [filename];
      return `${[letter, ...paths].join("\0")}\0`;
    })
    .join("");

/**
 * The paths of a PR's files that need the user's approval, by the guard's own rule: the existing tests
 * and checks it changes, renames or deletes, and the few files that need it even when new. A rename
 * needs it for each of its names that would on its own, so an okayed test can't become a workflow.
 */
export function guardedPaths(files: ChangedFile[]): string[] {
  return protectedChanges(nameStatus(files)).flatMap(({ status, paths: [from = "", to] }) => {
    if (to === undefined) return [from];
    if (status.startsWith("C")) return [to];
    const alone = protectedChanges(`D\0${from}\0A\0${to}\0`);
    return alone.map(({ paths }) => paths[0] ?? "");
  });
}

const MOST_NAMED = 10;
function list(paths: string[]): string {
  const shown = paths.slice(0, MOST_NAMED).map((path) => plain(path, 200));
  const more = paths.length - shown.length;
  return `${shown.join(", ")}${more ? ` and ${more} more` : ""}`;
}

/**
 * What a PR that changes these needs the user for: the ones they didn't okay on the ticket as they
 * approved it, or that they okayed them all.
 */
export function testsWhy(guarded: string[], approved: string | null | undefined): string {
  const named = new Set(namedTests(approved));
  const other = guarded.filter((path) => !named.has(path));
  if (other.length)
    return `it changes ${list(other)}, which you didn't okay on its ticket and only you may approve`;
  return `it changes only existing tests you okayed on its ticket (${list(guarded)})`;
}

/** That, as the done check's notes keep it, for a PR whose guard asks for the user's label. */
export async function testsNote(
  store: TicketStore,
  gh: Gh,
  { repo, number }: TicketKey,
  { guard, pr }: EvidencePage,
): Promise<string[]> {
  if (guard.state !== "needs-label") return [];
  const approved = store.approvedBody(repo, number)?.text;
  const files = await listed<ChangedFile>(gh, `repos/${repo}/pulls/${pr.number}/files`);
  const guarded = guardedPaths(files);
  // Of a list GitHub cuts short, nobody can say that it holds no other.
  return guarded.length && files.length < MOST_FILES ? [testsWhy(guarded, approved)] : [];
}
