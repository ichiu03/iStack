// A change its agent finds trivial goes without pstack, and never without a check. The agent says so in a
// file in its outbox (saidFiles), and nothing else counts. As the run hands in, iStack answers from what the
// branch really changed, never from the agent's words, and before anything is pushed. A change it doesn't
// take as trivial goes back to the same agent, once a ticket, to be done with pstack whole. See
// docs/architecture.md, "A trivial change".
import type { Attempt, TicketKey } from "../api.ts";
import type { Gh } from "../gh.ts";
import { isOwnRepo } from "../repos.ts";
import { plain } from "../review/plain.ts";
import { agentLine } from "./agent-words.ts";
import { type BranchChange, NotTrivial } from "./branch-files.ts";
import { handedText } from "./handed-in.ts";
import { GithubFiles } from "./isolation.ts";
import { inQuotes } from "./last-try.ts";
import { guardedFiles, isUnseen } from "./okayed-tests.ts";
import { handedParts } from "./piece-words.ts";
import { changeRisk, PICTURE_OR_FONT, pathsOf, rulesOf, whyFinal } from "./risk.ts";
import type { TicketStore } from "./store.ts";

/** The most characters kept of an agent's reason. */
const LONG = 300;

/** What a ticket's next run goes by: why its change isn't trivial, or that it was taken as that. */
export type TrivialAnswer = { refused: string } | { taken: true };

/** An agent's reason as the user reads it; undefined for a file with no words, which says nothing. */
export function trivialWhy(said: string | null | undefined, clone: string): string | undefined {
  if (!said || !/[^\s\p{C}]/u.test(said)) return undefined;
  return agentLine(handedText(said, clone), clone, LONG) || "It didn't say why.";
}

const named = (path: string) => plain(path, 120);
const IN_GITHUB = /^\.github(?:\/|$)/i;
const github = (path: string) =>
  `it changes ${named(path)}, and what is in .github is only yours to change`;
const UNREAD = "iStack can't read all of what it changes";

/** What a change does to the tests that were there and to what judges them, by the guard's own rule. */
function touchesChecks({ files, before, links }: BranchChange, isOwn: boolean): string | null {
  const [first] = guardedFiles(files, before, links, isOwn);
  if (!first) return null;
  const { did, path, other } = first;
  return `it ${did} ${named(path)}${other ? "" : ", which is a test or judges the work"}`;
}

/** Why a change isn't trivial, by its files and its repo's rules alone, or null. */
async function byFiles(
  gh: Gh,
  repo: string,
  change: BranchChange,
  tickets: string[],
): Promise<string | null> {
  const { files } = change;
  const inGithub = files.flatMap(pathsOf).find((path) => IN_GITHUB.test(path));
  if (inGithub) return github(inGithub);
  const hidden = (one: (typeof files)[number]) =>
    isUnseen(one) && !PICTURE_OR_FONT.test(one.filename);
  if (!files.length || files.some(hidden)) return UNREAD;
  const checks = touchesChecks(change, await isOwnRepo(repo));
  if (checks) return checks;
  const { level, raised } = await changeRisk(null, files, await rulesOf(gh, repo));
  if (level === "high") return raised;
  const final = whyFinal({ tickets, body: null, files });
  return final && `it can't be undone (${final})`;
}

/** Why the ticket's change can't be trivial, whatever this branch holds, or null. */
function byTicket(store: TicketStore, { repo, number, fix_pr }: Attempt): string | null {
  if (store.ticket(repo, number)?.risk === "high") return "its ticket is labelled high risk";
  const raised = store.raisedRisk(repo, number);
  if (raised) return raised;
  const final = fix_pr ? store.oneWay(repo, fix_pr) : null;
  return final && `it can't be undone (${final})`;
}

type WithStore = <T>(work: (store: TicketStore) => T) => T;

/** iStack's answer to a run that says its change is trivial: why it isn't, or null. */
async function answer(
  withStore: WithStore,
  gh: Gh,
  attempt: Attempt,
  read: () => Promise<BranchChange>,
): Promise<string | null> {
  const { repo, number } = attempt;
  const known = withStore((store) => byTicket(store, attempt));
  if (known) return known;
  const tickets = withStore((store) =>
    [store.approvedBody(repo, number)?.text, store.body(repo, number)?.text].map(
      (one) => one ?? "",
    ),
  );
  try {
    return await byFiles(gh, repo, await read(), tickets);
  } catch (error) {
    return error instanceof GithubFiles ? github(error.path) : UNREAD;
  }
}

/**
 * Answers a run that says its change is trivial, for `why`, as it hands in, and keeps that before anything
 * is pushed, so that no engine that takes over later has to ask. Throws NotTrivial when it isn't. Once a
 * ticket was refused nothing more is heard of it: a later run's change goes in as any other. False then.
 */
export async function weighTrivial(
  withStore: WithStore,
  gh: Gh,
  attempt: Attempt,
  why: string,
  read: () => Promise<BranchChange>,
): Promise<boolean> {
  const { repo, number } = attempt;
  const before = withStore((store) => refusal(store, attempt));
  if (before && before.attempt !== attempt.attempt) return false;
  const refused = before?.refused ?? (await answer(withStore, gh, attempt, read));
  withStore((store) =>
    store.keepTrivial({ repo, number }, { attempt: attempt.attempt, why, refused }),
  );
  if (refused) throw new NotTrivial(refused);
  return true;
}

const refusal = (store: TicketStore, { repo, number }: TicketKey) =>
  store.trivials(repo, number).find(({ refused }) => refused !== null);

/** What an earlier run of the ticket was answered, for one that goes on; undefined for nothing. */
export function answered(store: TicketStore, attempt: Attempt): TrivialAnswer | undefined {
  const refused = refusal(store, attempt)?.refused;
  if (refused) return { refused };
  return attempt.fix_pr && taken(store, attempt, attempt.fix_pr).length
    ? { taken: true }
    : undefined;
}

/** The ticket's runs that others' commits didn't overtake: one they did keeps its PR, and pushed nothing to it. */
const notOvertaken = (store: TicketStore, { repo, number }: TicketKey) =>
  store.attempts(repo, number).filter(({ outcome }) => outcome !== "superseded");

/** The ticket's runs on the branch that `pr` was opened from, which several may have handed in to (pieces.ts). */
function onItsBranch(store: TicketStore, key: TicketKey, pr: number) {
  const runs = notOvertaken(store, key);
  const opened = runs.find((run) => run.pr === pr)?.branch;
  return runs.filter(({ branch }) => branch === opened);
}

/** The claims iStack took of runs whose work the pull request `pr` holds, in order. */
function taken(store: TicketStore, { repo, number }: TicketKey, pr: number) {
  // Also of one that couldn't open it from the ticket's own branch, which had its work by then.
  const before = onItsBranch(store, { repo, number }, pr).filter((run) => store.hasPushed(run));
  const its = notOvertaken(store, { repo, number }).filter((run) => run.pr === pr);
  const runs = [...its, ...before];
  const mine = new Set(runs.map(({ attempt }) => attempt));
  return store.trivials(repo, number).filter((one) => !one.refused && mine.has(one.attempt));
}

/** What of the pull request's work went without pstack, by which of the runs that pushed to it claimed that. */
function whatWent(store: TicketStore, { repo, number }: TicketKey, pr: number, claimed: number[]) {
  const runs = notOvertaken(store, { repo, number }).filter(
    (run) => (run.pr === pr || run.fix_pr === pr) && store.hasPushed(run),
  );
  const before = onItsBranch(store, { repo, number }, pr).filter(
    (run) => handedParts(store, run) || store.hasPushed(run),
  );
  const all = [...runs, ...before];
  const pushed = all.map(({ attempt }) => attempt);
  const withIt = pushed.filter((attempt) => !claimed.includes(attempt));
  const found = "its agent found the change trivial.";
  if (!withIt.length) return `It went without pstack: ${found}`;
  if (withIt.every((attempt) => attempt > Math.max(...claimed))) {
    return `Its first version went without pstack: ${found} What came later was made with it.`;
  }
  return `Part of it went without pstack: ${found} The rest was made with it.`;
}

/** What the user reads of finished work that went without pstack, or partly; none for any other. */
export function withoutPstack(
  store: TicketStore,
  ticket: TicketKey,
  pr: number | null,
): { without_pstack?: string } {
  if (pr === null) return {};
  const claims = taken(store, ticket, pr);
  const last = claims.at(-1);
  if (!last) return {};
  const what = whatWent(
    store,
    ticket,
    pr,
    claims.map(({ attempt }) => attempt),
  );
  return {
    without_pstack: `${what} Its checks are the same as any other's. The agent's reason: ${inQuotes(last.why)}`,
  };
}
