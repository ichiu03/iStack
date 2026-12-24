// The problems agents report, as rows: what the store has of them, once each, and what became of them
// without Alfred. It reads and writes the store alone, so it spends nothing and works at the daily limit.
import { randomUUID } from "node:crypto";
import type { TicketState } from "../api.ts";
import { lastTry } from "../conductor/last-try.ts";
import type { TicketStore } from "../conductor/store.ts";
import type { Problem, ProblemData, ProblemState } from "./rows.ts";
import { sameAs } from "./same.ts";

/** How many of one run's list Alfred writes up by himself; the rest show in the agent's words. */
export const MOST_WRITTEN = 10;
const TOO_MANY = `Alfred writes up the first ${MOST_WRITTEN} problems of one run by himself. These are the agent's own words.`;

/** What a problem holds of its work once that has ended. */
export const ENDED = { work: null, pid: null, pid_started: null, dir: null };
/** Those that nobody is at work on and that wait for the user or for Alfred. */
const IDLE: readonly ProblemState[] = ["waiting", "ready", "raw"];

type Reported = Pick<Problem, "repo" | "number" | "attempt" | "n" | "said"> & { changed?: boolean };

/** The tickets whose agent says they can't be done as they are written, with what it says. */
function wrongTickets(store: TicketStore, repo: string): Reported[] {
  return store.routedTickets().flatMap((ticket) => {
    if (ticket.repo !== repo || ticket.state !== "needs_user") return [];
    const { last_try } = lastTry(store, ticket);
    const last = store.lastAttempt(repo, ticket.number);
    if (last_try?.outcome !== "ticket_problem" || !last) return [];
    const said = { title: ticket.title, body: last.reason ?? "" };
    const changed = last_try.changed === true;
    return [{ repo, number: ticket.number, attempt: last.attempt, n: 0, said, changed }];
  });
}

const keyOf = ({ number, attempt, n }: Pick<Problem, "number" | "attempt" | "n">) =>
  `${number}/${attempt}/${n}`;

const NEW: Omit<ProblemData, "said" | "at"> = {
  ...{
    draft: null,
    what: "",
    base: null,
    note: null,
    same: null,
    seen: false,
    filed: null,
    done: null,
  },
  ...{ writes: 0, tries: 0, cuts: 0, later: null, ...ENDED },
};

function reported({ changed: _, ...one }: Reported, at: string): Problem {
  const over = one.n > MOST_WRITTEN;
  return {
    ...{ ...NEW, ...one, id: randomUUID(), at, owner_pid: 0, owner_started: "" },
    ...(over ? { state: "raw", note: TOO_MANY } : { state: "waiting" }),
  };
}

/** Where a ticket may be after a yes that didn't get to its end: pressing it again finishes that. */
const UNFINISHED: readonly (TicketState | undefined)[] = ["new", "awaiting_approval", "needs_user"];

/** What a correction of a ticket has come to now that its ticket no longer waits for one. */
function overtaken(store: TicketStore, problem: Problem): ProblemState | null {
  const { repo, number, tries, filed } = problem;
  if (tries > 0 && UNFINISHED.includes(store.ticket(repo, number)?.state)) return null;
  return filed === null ? "gone" : "filed";
}

/** What a problem nobody is at work on has become, by the store alone; null while it stands. */
function became(
  store: TicketStore,
  all: readonly Problem[],
  problem: Problem,
  wrong: ReadonlySet<string>,
): Partial<Problem> | null {
  if (!IDLE.includes(problem.state)) return null;
  if (problem.n === 0) {
    const state = wrong.has(keyOf(problem)) ? null : overtaken(store, problem);
    return state && { state };
  }
  const same = sameAs(store, all, problem);
  return same === null ? null : { state: "same", same };
}

/** Takes in what agents have reported since the last look, and settles what is settled without Alfred. */
export function gatherProblems(store: TicketStore, repo: string, now: Date): void {
  const at = now.toISOString();
  const wrong = wrongTickets(store, repo);
  const spotted = store
    .spotted(repo)
    .map(({ title, body, ...key }): Reported => ({ ...key, said: { title, body } }));
  const known = new Set(store.problems(repo).map(keyOf));
  // A ticket whose text has changed since may well be right by now.
  for (const one of [...wrong, ...spotted].filter((one) => !one.changed && !known.has(keyOf(one))))
    store.addProblem(reported(one, at), at);
  const still = new Set(wrong.map(keyOf));
  // One at a time, on what the last left: of three alike, the later two are the same as the first.
  for (const { id } of store.problems(repo)) {
    const all = store.problems(repo);
    const problem = all.find((one) => one.id === id);
    const now = problem && became(store, all, problem, still);
    if (now) store.putProblem({ ...problem, ...now }, at);
  }
}
