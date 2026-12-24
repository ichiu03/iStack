// What the store says, in plain words, of merges that broke the default branch: for the window, for the
// ticket, and for what holds every other merge. What finds them and undoes them is undo.ts.
// See docs/architecture.md, "When main breaks".
import type { MainView, TicketKey } from "../api.ts";
import type { TicketStore } from "./store.ts";
import type { WatchRow } from "./undo-rows.ts";

/** Why an undo waits that only the user's yes to its changed tests holds up. */
export const LABEL = "it takes back tests or checks, so it needs your tests-approved label";
const HOLDS = "iStack merges nothing else by itself until main passes again.";
/** How long a merge that nobody could judge is still worth a word. */
const TOLD_MS = 24 * 60 * 60_000;

const pull = (pr: number | null) => `pull request #${pr}`;

/** What is being done about a merge that broke it. */
function undoing({ undo_pr, why }: WatchRow): string {
  if (undo_pr === null) return why ? `Its undo waits: ${why}.` : "iStack is preparing its undo.";
  const undo = `Its undo is ${pull(undo_pr)}`;
  return why
    ? `${undo}, not merged yet: ${why}.`
    : `${undo}, which goes in once its own checks pass.`;
}

/** Where a merge after which the default branch failed its checks stands. */
function redWords(row: WatchRow): string {
  const { pr, undo_pr, state, why } = row;
  const because = why ? `: ${why}` : "";
  if (state === "broke" && undo_pr !== null && why === LABEL)
    return `Pull request #${pr} broke main: add the tests-approved label to ${pull(undo_pr)} to undo it.`;
  if (state === "broke") return `Pull request #${pr} broke main. ${undoing(row)}`;
  if (state === "undone" || state === "returned") {
    const still = why ? `, but ${why}` : ". Main's checks on that haven't finished";
    return `Pull request #${pr} broke main, and ${pull(undo_pr)} undid it${still}.`;
  }
  if (row.broke !== null)
    return `Pull request #${pr} broke main, and iStack won't undo it${because}.`;
  return `Main fails its checks since pull request #${pr}, but iStack doesn't blame it${because}.`;
}

/** The merges since which the default branch hasn't passed its checks, one iStack is undoing first. */
const redOnes = (store: TicketStore, repo: string) => {
  const red = store.mainWatches(repo).filter((row) => row.red);
  return [...red.filter((row) => row.state === "broke"), ...red];
};

/** Why nothing is merged by itself while the default branch fails its checks; null while it doesn't. */
export function mainHolds(store: TicketStore, repo: string): string | null {
  const [first] = redOnes(store, repo);
  return first ? `${redWords(first)} ${HOLDS}` : null;
}

/** What the window says of the default branch after the engine's merges; nothing while it is fine. */
export function mainView(store: TicketStore, repo: string, now: Date): { main?: MainView } {
  const broken = mainHolds(store, repo);
  if (broken) return { main: { broken: true, says: broken } };
  const rows = store.mainWatches(repo);
  const stuck = rows.find((row) => row.state === "undone" && row.why);
  if (stuck) {
    const says = `Pull request #${stuck.pr} broke main and was undone, but ticket #${stuck.number} can't go on yet: ${stuck.why}.`;
    return { main: { broken: false, says } };
  }
  const [last] = rows;
  if (!last?.why || (last.state !== "watching" && last.state !== "unsure")) return {};
  if (now.getTime() - Date.parse(last.started_at) > TOLD_MS) return {};
  const says = `iStack can't tell whether ${pull(last.pr)} broke main: ${last.why}. It undoes nothing.`;
  return { main: { broken: false, says } };
}

/** A merge of a ticket's that was undone, for the run that does its work again. */
export interface Undone {
  pr: number;
  /** The PR that undid it. */
  undo: number | null;
  /** The commit that merged it, which the default branch's history still has. */
  commit: string | null;
  /** The checks that failed, and what they printed: untrusted. */
  broke: string;
}

/** The merge the ticket's next run, or the one going on, does again; none once a later PR replaced it. */
export function undoneFor(store: TicketStore, key: TicketKey): Undone | undefined {
  const last = store.undoneMerges(key).at(-1);
  if (!last) return undefined;
  const pr = store.attempts(key.repo, key.number).findLast((run) => run.pr !== null)?.pr;
  if (pr !== last.pr) return undefined;
  return { pr, undo: last.undo_pr, commit: last.merge_commit, broke: last.broke ?? "" };
}

/** How a ticket whose merge was undone came to go on, in a sentence. */
export const undoneWords = ({ pr }: Pick<Undone, "pr">) =>
  `Its pull request #${pr} broke main once it was merged, so that was undone.`;
