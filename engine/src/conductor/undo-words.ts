// What the store says, in plain words, of merges that broke the default branch: for the window, for the
// ticket, and for what holds every other merge. What finds them and undoes them is undo.ts.
// See docs/architecture.md, "When main breaks".
import type { AutoMergeSetting, MainView, TicketKey } from "../api.ts";
import type { TicketStore } from "./store.ts";
import type { WatchRow } from "./undo-rows.ts";

/** Why an undo waits that only the user's yes to its changed tests holds up. */
export const LABEL = "it takes back tests or checks, so it needs your tests-approved label";
/** How it ends what GitHub itself has against an undo, which may pass by itself: a check that still runs. */
export const ON_GITHUB = "so see on GitHub what it needs";
/** What is said of a merge since which main had passed its checks, before it failed them again. */
export const REPAIRED = "main had passed its checks with it, so repair main yourself";
const HOLDS = "iStack merges nothing else by itself until main passes again.";
/** How long a merge that nobody could judge is still worth a word. */
const TOLD_MS = 24 * 60 * 60_000;
/** How long after its last answer about a merge the engine merges others: longer than between two looks. */
const UNSEEN_MS = 10 * 60_000;

const pull = (pr: number | null) => `pull request #${pr}`;

/** What is being done about a merge that broke it; `on` says whether the engine may do anything. */
function undoing({ undo_pr, why, stuck }: WatchRow, on: boolean): string {
  if (!on && undo_pr === null)
    return "Merging by itself is off, so turn that on and iStack undoes it.";
  if (!on) return `Merging by itself is off, so merge its undo, ${pull(undo_pr)}, yourself.`;
  const waits = stuck ? `main can't pass by itself: ${stuck}` : why;
  if (undo_pr === null)
    return waits ? `Its undo waits: ${waits}.` : "iStack is preparing its undo.";
  const undo = `Its undo is ${pull(undo_pr)}`;
  return waits
    ? `${undo}, not merged yet: ${waits}.`
    : `${undo}, which goes in once its own checks pass.`;
}

/** What a merge that is out again leaves to say. */
function outWords({ pr, undo_pr, why, broke }: WatchRow, stuck: string | null): string {
  const what = broke === null ? `Main broke after ${pull(pr)}` : `Pull request #${pr} broke main`;
  const undid = undo_pr === null ? "it was taken out again" : `${pull(undo_pr)} undid it`;
  const still = stuck ? `, but main ${stuck}` : why && `, but ${why}`;
  return `${what}, and ${undid}${still || ". Main's checks on that haven't finished"}.`;
}

/** The same for one nobody blames, or that nobody can judge yet. */
function failsWords({ pr, state, why, stuck }: WatchRow): string {
  const repaired = why === REPAIRED;
  const since = repaired
    ? `Main fails its checks for something newer than ${pull(pr)}, after which it had passed them`
    : `Main fails its checks since ${pull(pr)}`;
  if (stuck) return `${since}, and can't pass by itself: ${stuck}.`;
  if (repaired) return `${since}, so repair main yourself.`;
  const said = why ? `: ${why}.` : ".";
  if (state === "watching") return `${since}, which iStack is looking into${said}`;
  return `${since}, but iStack doesn't blame it${said}`;
}

/** Where a merge after which the default branch failed its checks stands. */
function redWords(row: WatchRow, on: boolean): string {
  const { pr, undo_pr, state, why } = row;
  if (state === "broke") {
    if (on && undo_pr !== null && why === LABEL)
      return `Pull request #${pr} broke main: add the tests-approved label to ${pull(undo_pr)} to undo it.`;
    return `Pull request #${pr} broke main. ${undoing(row, on)}`;
  }
  if (state === "undone" || state === "returned")
    return outWords(row, row.stuck && `can't pass by itself: ${row.stuck}`);
  return failsWords(row);
}

/** The merges since which the default branch hasn't passed its checks, one iStack is undoing first. */
const redOnes = (store: TicketStore, repo: string) => {
  const red = store.mainWatches(repo).filter((row) => row.red);
  return [...red.filter((row) => row.state === "broke"), ...red];
};

/** Why nothing is merged by itself: the default branch fails its checks, or nobody has looked; else null. */
export function mainHolds(store: TicketStore, repo: string, now: Date): string | null {
  const [first] = redOnes(store, repo);
  if (first) return `${redWords(first, true)} ${HOLDS}`;
  const unseen = store
    .mainWatches(repo)
    .find((row) => row.state === "watching" && now.getTime() - Date.parse(row.seen_at) > UNSEEN_MS);
  if (!unseen) return null;
  return `iStack hasn't been able to look at main since it merged ${pull(unseen.pr)}, so it merges nothing else by itself until it has.`;
}

/**
 * Why no clash with the default branch is settled now, or null: what is undone there may change what
 * clashes, and what was settled would fail the same checks.
 */
export const mainFirst = (...of: Parameters<typeof mainHolds>): string | null =>
  mainHolds(...of) && "main has to pass its checks first";

/** How things are with the default branch after the engine's merges, and the merge that is about. */
export interface MainStand extends MainView {
  row: WatchRow;
  /** It goes on only once the user does what `says` ends in. */
  yours: boolean;
}

/** Whether why something waits ends in what the user can do about it, as undo.ts words them all. */
const asksUser = (why: string | null) => /, so /.test(why ?? "");

/** While it fails its checks, by the merge `row`. */
function brokenStand(row: WatchRow, on: boolean): MainStand {
  const says = [redWords(row, on), ...(on ? [HOLDS] : [])].join(" ");
  const theirs = row.stuck !== null || asksUser(row.why);
  return { row, broken: true, says, yours: theirs || (row.state === "broke" && !on) };
}

/** Once the merge `row` is out again, while its ticket can't go on. */
function outStand(row: WatchRow, on: boolean): MainStand {
  const why = on
    ? `can't go on yet: ${row.why}`
    : "goes on only once you turn merging by itself on";
  const says = `Pull request #${row.pr} is out of main again, but ticket #${row.number} ${why}.`;
  return { row, broken: false, says, yours: !on };
}

/** How things are with the default branch after the engine's merges; null while it is fine. */
export function mainStands(
  store: TicketStore,
  repo: string,
  now: Date,
  on: boolean,
): MainStand | null {
  const [first] = redOnes(store, repo);
  if (first) return brokenStand(first, on);
  const rows = store.mainWatches(repo);
  const back = rows.find((row) => row.state === "undone" && (row.why || !on));
  if (back) return outStand(back, on);
  const [last] = rows;
  if (!last?.why || (last.state !== "watching" && last.state !== "unsure")) return null;
  if (now.getTime() - Date.parse(last.seen_at) > TOLD_MS) return null;
  const says = `iStack can't tell whether ${pull(last.pr)} broke main: ${last.why}. It undoes nothing.`;
  return { row: last, broken: false, says, yours: asksUser(last.why) };
}

/** Why nothing is merged by itself (`held`), as it is with merging by itself as the user has set it. */
export function heldAs(
  store: TicketStore,
  repo: string,
  { auto_merge, held }: AutoMergeSetting,
  now: Date,
): string | null {
  const main = held === null ? null : mainStands(store, repo, now, auto_merge === "on");
  return main?.broken ? main.says : held;
}

/** What the window says of the default branch after the engine's merges; nothing while it is fine. */
export function mainView(...of: Parameters<typeof mainStands>): { main?: MainView } {
  const stand = mainStands(...of);
  return stand ? { main: { broken: stand.broken, says: stand.says } } : {};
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
  `Main broke after its pull request #${pr} was merged, so that was undone.`;
