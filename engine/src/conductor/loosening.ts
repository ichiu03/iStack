// What a finished change does to the checks that judge it: the ones it loosens, by the guard's own rule
// for what a check is (ci/loosened.ts), told in plain words, and the proof such a change needs before it
// may merge by itself. See docs/architecture.md, "Loosened checks".
import { HIDDEN, type Loosened, loosened } from "../../../ci/loosened.ts";
import type { EvidencePage, LoosenedCheck } from "../api.ts";
import { type Gh, listed } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { evidence } from "./reviews.ts";
import type { ChangedFile } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/**
 * That a PR's loosened checks are right to loosen: shown by a fresh agent, and signed off by a second
 * one, neither of them the one that made the change. It holds for exactly what they looked at.
 */
export interface LooseningProof {
  /** The commit they looked at. */
  head: string;
  checks: LoosenedCheck[];
  /** The runs of the agent that proved it and of the one that signed it off. */
  proven_by: string;
  signed_by: string;
}

/**
 * The one place that proof comes from. There is none yet, so every loosened check waits for the user:
 * the fresh agent that runs a change (6.2 in docs/plans/istack-plus-pstack-build.md) is to keep its
 * own in the store, and this to read it from there.
 */
export function looseningProof(
  _store: TicketStore,
  _of: { repo: string; pr: number },
): LooseningProof | null {
  return null;
}

const same = (a: LoosenedCheck, b: LoosenedCheck) =>
  a.check === b.check && a.file === b.file && a.before === b.before && a.after === b.after;

/** Whether `proof` covers every one of `checks` at `head`, and two agents stand behind it. */
export function signedOff(
  proof: LooseningProof | null,
  head: string,
  checks: LoosenedCheck[],
): boolean {
  if (proof?.head !== head || !proof.proven_by || !proof.signed_by) return false;
  const covered = checks.every((one) => proof.checks.some((other) => same(one, other)));
  return covered && proof.proven_by !== proof.signed_by;
}

/** The files a PR changes, as GitHub lists them. */
export const changedFiles = (gh: Gh, repo: string, pr: number) =>
  listed<ChangedFile>(gh, `repos/${repo}/pulls/${pr}/files`);

const MOST_SAID = 600;

const shown = ({ check, file, before, after }: Loosened): LoosenedCheck => ({
  ...{ check: plain(check, 120), file: plain(file, 120) },
  ...{ before: plain(before, 160), after: plain(after, 160) },
});

/** What the PR's "Test changes" says of these checks: the items that name one's file, else all of it. */
function saidOf(testChanges: string, checks: LoosenedCheck[]): string | null {
  const items = testChanges.split(/\n(?=\s*[-*] )/).map((one) => one.replace(/^\s*[-*] /, ""));
  const names = checks.flatMap(({ file }) => [file, file.split("/").at(-1) ?? file]);
  const about = items.filter((item) => names.some((name) => item.includes(name)));
  const said = (about.length ? about : items).join(" ").trim();
  return !checks.length || /^(?:none\W*)?$/i.test(said) ? null : plain(said, MOST_SAID);
}

/** The checks a PR with these files loosens, with what its agent says of them. */
export function looseningOf(
  files: ChangedFile[],
  { testChanges }: Pick<EvidencePage, "testChanges">,
): NonNullable<EvidencePage["loosened"]> {
  const checks = loosened(files).map(shown);
  return { checks, says: saidOf(testChanges, checks) };
}

/** What a PR that loosens these does, in a few words; null when it loosens none. */
export function loosens(checks: LoosenedCheck[]): string | null {
  const seen = checks.filter(({ check }) => check !== HIDDEN);
  const [first] = seen;
  if (!checks.length) return null;
  if (!first) return "GitHub doesn't show all it changes, so it may loosen a check";
  const more = seen.length > 1 ? ` and ${seen.length - 1} more` : "";
  return `it loosens, or may loosen, ${first.check}${more}`;
}

/** Why a PR that loosens a check isn't merged by itself, whatever its risk and labels; or null. */
export function needsSignOff(
  store: TicketStore,
  of: { repo: string; pr: number; head: string },
  checks: LoosenedCheck[],
): string | null {
  const what = loosens(checks);
  if (!what || signedOff(looseningProof(store, of), of.head, checks)) return null;
  return `${what}, which takes a fresh agent's proof and a second sign-off. iStack can't get those yet, so it waits for you`;
}

/** The same for the report: one line for each, and its agent's reason. */
export const loosenedNotes = ({ loosened }: Pick<EvidencePage, "loosened">): string[] => [
  ...(loosened?.checks ?? []).map(
    ({ check, file, before, after }) =>
      `It loosens, or may loosen, ${check} in ${file}: it was ${before}, now ${after}.`,
  ),
  ...(loosened?.says ? [`Its agent says of that: “${loosened.says}”`] : []),
];

/** The done check on a PR, with the checks it loosens, for the window. */
export async function evidenceShown(
  store: TicketStore,
  gh: Gh,
  repo: string,
  pr: number,
): Promise<EvidencePage> {
  const [page, files] = await Promise.all([
    evidence(store, gh, repo, pr),
    changedFiles(gh, repo, pr).catch(() => null),
  ]);
  return { ...page, loosened: files && looseningOf(files, page) };
}
