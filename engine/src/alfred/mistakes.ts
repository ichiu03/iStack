// The user's corrections: what Alfred may say of them in public, and the two tickets the engine writes
// from them. One logs the rows that wait for `docs/mistakes.md`, one asks for a check on a mistake made
// twice. Both are drafts until the user's yes. See docs/architecture.md, "Corrections".
import { lstatSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { noPaths } from "../conductor/review-words.ts";
import type { TicketStore } from "../conductor/store.ts";
import { MISTAKES_FILE, type Row, readRows, rowLine, shortRow } from "../mistakes.ts";
import { BLOCK, LINE } from "../review/plain.ts";
import type { Drafted } from "./answer.ts";
import { type Correction, type KeptCorrection, rowOf } from "./correction-rows.ts";
import { offered } from "./requests.ts";
import type { AlfredRequest, Draft } from "./rows.ts";

/** A correction as he says it, once checked. The whole list of them replaces the request's last one. */
export interface SaidMistake
  extends Pick<Correction, "what" | "fix" | "kind" | "files" | "ticket"> {
  /** Which of the request's list so far it is, from 1; null for a new one. */
  entry: number | null;
  /** Which of the logged mistakes he was shown is of the same kind, from 1. */
  like: number | null;
}

/** A mistake as Alfred is shown it to compare with: one iStack keeps has its id, and `waits` for a ticket. */
export type Past = Row & { id?: number; waits?: boolean };

/** The most rows of one log ticket: as many as one answer of his can hold, and enough to offer one. */
export const MOST_ROWS = 10;
/** The file is the repo's own text, so a larger one is no log. */
export const MOST_BYTES = 1024 * 1024;
/** What Alfred is shown of the logged mistakes: the newest, each cut to `row` characters. */
const SHOWN = { rows: 60, row: 500, chars: 20_000 };
/** The most characters of rows in one log ticket: the window shows no more than a block of its Why. */
const MOST_LOGGED = BLOCK - 500;

/** The rows of the log in `clone`, null when the repo keeps no such file: then nothing is logged. */
export async function readLog(clone: string): Promise<Row[] | null> {
  const path = join(clone, MISTAKES_FILE);
  const about = await lstat(path).catch(() => null);
  if (!about?.isFile() || about.size > MOST_BYTES) return null;
  return readRows(await readFile(path, "utf8"));
}

/** The corrections iStack keeps for the repo, those that wait for a ticket, and the open tickets about them. */
function kept(store: TicketStore, repo: string) {
  const all = store.corrections(repo);
  const now = (number: number) => {
    const ticket = store.ticket(repo, number);
    if (ticket?.state === "merged") return "merged";
    return !ticket || ticket.github === "open" ? "open" : "closed";
  };
  const open = all.flatMap(({ tickets = [] }) => tickets).filter((one) => now(one) === "open");
  const waits = ({ tickets = [] }: Correction) => tickets.every((one) => now(one) === "closed");
  return { all, waiting: all.filter(waits), open };
}

/** What Alfred compares a correction with: the log's `rows`, then those kept that are in neither it nor `request`. */
export function pastMistakes(
  store: TicketStore,
  { repo, mistakes = [] }: Pick<AlfredRequest, "repo" | "mistakes">,
  rows: Row[],
): Past[] {
  const known = new Set(rows.map(({ what }) => what));
  const { all, waiting } = kept(store, repo);
  const own = all
    .filter(({ id }) => !mistakes.some((one) => one.id === id))
    .map((one) => ({ ...rowOf(one), id: one.id, waits: waiting.includes(one) }))
    .filter(({ what }) => !known.has(what));
  const shown = [...rows, ...own]
    .slice(-SHOWN.rows)
    .map((row) => ({ ...row, ...shortRow(row, SHOWN.row) }));
  let left = SHOWN.chars;
  const from = shown.findLastIndex((row) => {
    left -= rowLine(row).length;
    return left < 0;
  });
  return shown.slice(from + 1);
}

/** Whether `clone` has the file or folder at `path`, no link on the way there. */
export const hasPath = (clone: string) => (path: string) => {
  let at = clone;
  try {
    for (const part of path.replace(/\/$/, "").split("/")) {
      at = join(at, part);
      if (lstatSync(at).isSymbolicLink()) return false;
    }
    return true;
  } catch {
    return false;
  }
};

/** Paths of a machine that `noPaths` leaves: other systems' folders, and a home folder's variable. */
const OTHER_PATH =
  /(?<![\w./-])\/(?:root|srv|mnt|media|data|dev|System|nix)\/|\b[A-Za-z]:\\|\$HOME\b/;

/** Whether a text, the home folder in it being `~`, names a path of some machine. */
export const namesPath = (text: string): boolean => noPaths(text) !== text || OTHER_PATH.test(text);

/**
 * Text that does nothing on GitHub: no tag or comment that hides what follows, no link or picture, no
 * code mark left open, nobody mentioned and no other repo's issue linked to.
 */
export const inert = (text: string): string =>
  text
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "a link")
    .replace(/[\w.+-]{1,64}@[\w-]+\.[\w.-]+/g, "an address")
    .replace(/[\w.-]{1,100}\/[\w.-]{1,100}#\d+/g, "another repo's issue")
    .replace(/#(?=T\d)/g, "")
    .replace(/[`@\\]/g, "")
    .replaceAll("](", "] (")
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .trim();

/** The day it is where the user is: this Mac's. */
function today(at: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** How the user made a correction, naming the ticket it is about. */
function madeBy({ revises, log }: AlfredRequest, ticket: number | null, logs: boolean): string {
  if (revises !== null) return `the user, sending back #${revises}`;
  if (ticket) return `the user, on #${ticket}`;
  return log || logs ? "the user, telling Alfred" : "the user, changing the plan for #T01";
}

const body = (sections: Record<string, string>) =>
  Object.entries(sections)
    .map(([name, text]) => `### ${name}\n${text}`)
    .join("\n\n");

const waitsFor = (tickets: number[]) =>
  [...new Set(tickets)].map((number) => `#${number}`).join(", ") || "none";

/** The ticket that logs these mistakes and nothing else; `after` are the open ones that write there too. */
function logDraft(mistakes: readonly Correction[], after: number[]): Draft {
  const [first] = mistakes;
  const what = mistakes.length === 1 ? `a mistake: ${first?.kind}` : `${mistakes.length} mistakes`;
  return {
    ...{ title: `Log ${what}`, type: "docs" },
    body: body({
      Goal: `\`${MISTAKES_FILE}\` has the mistakes the user corrected.`,
      Why: [
        "A mistake that is written down shows when it is made again, and then earns a check.",
        `Each is a row at the end of the table, word for word:\n${mistakes.map((one) => rowLine(rowOf(one))).join("\n")}`,
      ].join("\n\n"),
      "Done criteria": `- [ ] \`${MISTAKES_FILE}\` ends with the rows under Why, word for word, and nothing else changes. Check: the PR's diff.`,
      ...{ Risk: "low", "Risk reason": "Docs only. Can be undone.", "Depends on": waitsFor(after) },
      ...{ Size: "S", Complexity: "low" },
    }),
  };
}

/** Both cases, one under the other, for the user to say whether they are the same mistake. */
const sideBySide = (cases: Row[], kind: string): string =>
  [
    `Both look like this: ${kind}.`,
    ...cases.map((row, i) => {
      const { date, by, what } = shortRow(row, LINE);
      return `${i + 1}. ${inert(`${date}, ${by}: ${what}`)}`;
    }),
  ].join("\n");

/** What a check's rows have as their check: its own ticket, whose number takes this place once it is filed. */
const ITS_NUMBER = "#T01";

/**
 * The ticket for a check on a mistake made twice. It adds the `rows` that wait for a ticket itself;
 * `there` are the cases whose row is in the file, or will be by the tickets `after`.
 */
const checkDraft = (
  kind: string,
  cases: string,
  { rows, there, after }: { rows: Row[]; there: number[]; after: number[] },
): Draft => {
  const lines = rows.map((row) => rowLine({ ...row, check: ITS_NUMBER }));
  const add = `The table in \`${MISTAKES_FILE}\` ends with the rows under Why, word for word.`;
  const fill = `The row of case ${there.join(" and of case ")} in \`${MISTAKES_FILE}\` has ${ITS_NUMBER} in its Check column.`;
  const logged = [...(rows.length ? [add] : []), ...(there.length ? [fill] : [])];
  return {
    ...{ title: `Add a check for: ${kind}`, type: "chore" },
    body: body({
      Goal: `A check catches this mistake before the user has to: ${kind}.`,
      Why: [
        "The user corrected it twice, so it gets a check, not another line of advice.",
        cases,
        ...(rows.length ? [`To add at the end of the log's table:\n${lines.join("\n")}`] : []),
        "Out of scope: the words of `AGENTS.md`, `CLAUDE.md`, a skill or a playbook, and everything in `vendor/pstack`. If one should change too, list it as a draft ticket.",
      ].join("\n\n"),
      "Done criteria": [
        "- [ ] A lint rule, a hook or a test catches this kind of mistake. Check: the PR names it, and CI or the hook runs it.",
        "- [ ] It fails on the real mistake, as it was made in case 2, and passes once that is put right. Check: both outputs, under Evidence in the PR.",
        ...logged.map((one) => `- [ ] ${one} Check: the PR's diff.`),
      ].join("\n"),
      ...{ Risk: "medium", "Risk reason": "Any test change is medium. Can be undone." },
      ...{ "Depends on": waitsFor(after), Size: "S", Complexity: "medium" },
    }),
  };
};

/** As many of those that wait as one log ticket shows whole with `beside`, the oldest first. */
function fitting(waiting: KeptCorrection[], beside: Correction[] = []): KeptCorrection[] {
  const length = (one: Correction) => rowLine(rowOf(one)).length + 1;
  let left = MOST_LOGGED - beside.reduce((sum, one) => sum + length(one), 0);
  const some = waiting.slice(0, Math.max(0, MOST_ROWS - beside.length));
  const over = some.findIndex((one) => {
    left -= length(one);
    return left < 0;
  });
  return over < 0 ? some : some.slice(0, over);
}

/** The parts of a request that his answer about mistakes changes. */
type Noted = Pick<AlfredRequest, "drafts" | "mistakes" | "log" | "log_next" | "dropped">;

/**
 * The request's drafts and corrections with what Alfred answered. A request that only logs has the
 * engine's own draft, made anew from the list each time, so what the user takes out is gone; with an
 * empty list it has none. As it begins, those that wait join the list.
 */
export function withMistakes(
  request: AlfredRequest,
  { drafts, mistakes: said, log: asks, drop }: Drafted,
  { past, at, store }: { past: readonly Past[]; at: Date; store: TicketStore },
): Noted {
  const before = request.mistakes ?? [];
  const log = request.log || (drafts.length === 0 && (asks || Boolean(said?.length)));
  const own =
    said?.map(({ entry, like, ...one }) => {
      const was = before[(entry ?? 0) - 1];
      const by = was && was.ticket === one.ticket ? was.by : madeBy(request, one.ticket, log);
      const match = past[(like ?? 0) - 1] ?? null;
      return { ...was, ...one, date: was?.date ?? today(at), by, like: match };
    }) ?? before;
  const gone = drop.flatMap((one) => (past[one - 1]?.waits ? (past[one - 1]?.id ?? []) : []));
  const left = before.flatMap(({ id }) => (id && !own.some((one) => one.id === id) ? id : []));
  const dropped = [...(request.dropped ?? []), ...gone, ...left];
  if (!log) return { drafts, mistakes: own, dropped, log_next: request.log_next || asks };
  const { waiting, open } = kept(store, request.repo);
  const fresh = waiting.filter(({ id }) => past.some((one) => one.id === id) && !gone.includes(id));
  const mistakes = request.log ? own : [...fitting(fresh, own), ...own];
  return { drafts: mistakes.length ? [logDraft(mistakes, open)] : [], mistakes, dropped, log };
}

/** The ticket of a request that has ended with one on GitHub; none while it goes on or is looked up. */
const endedWith = ({ phase, work, filed }: AlfredRequest) =>
  work === null && (phase === "filed" || phase === "cancelled") ? filed["01"] : undefined;

/** How a correction was made, a draft's name in it replaced by its number once that is filed. */
const numbered = (by: string, filed: Record<string, number>) =>
  by.replace(/#T(\d\d)/, (draft, at) => (filed[at] ? `#${filed[at]}` : draft));

/**
 * Keeps what a request that has just stopped says of the corrections: those the user dropped or
 * reworded at once, its own once it has ended with a ticket on GitHub.
 */
export function keepMistakes(store: TicketStore, request: AlfredRequest): void {
  const { repo, mistakes = [], dropped = [], adds = [], log, filed } = request;
  for (const id of dropped) store.dropCorrection(id);
  const number = endedWith(request);
  const put = (one: Correction, writes = false) => {
    const tickets = writes && number ? [...(one.tickets ?? []), number] : one.tickets;
    store.putCorrection(repo, { ...one, ...(tickets && { tickets }) });
  };
  const own = mistakes.filter(({ id }) => id || number);
  for (const one of own) put({ ...one, by: numbered(one.by, filed) }, log);
  const about = store.corrections(repo).filter(({ id }) => adds.includes(id));
  for (const one of about) put(one, true);
}

/** The corrections that wait, as one log ticket: when the user asked for it, or enough new ones wait. */
function logOffer(store: TicketStore, repo: string, asked: boolean) {
  const { waiting, open } = kept(store, repo);
  const fresh = waiting.filter(({ tickets, offered }) => !tickets?.length && !offered);
  if (waiting.length === 0 || !(asked || fresh.length >= MOST_ROWS)) return null;
  const mistakes = fitting(waiting).map((one) => ({ ...one, offered: true }));
  for (const one of mistakes) store.putCorrection(repo, one);
  const say = `What you corrected can go in \`${MISTAKES_FILE}\`, which anyone can read: the rows are below. Tell me what to reword or leave out. If you cancel, they stay in iStack.`;
  return { say, drafts: [logDraft(mistakes, open)], mistakes, log: true };
}

/** The first correction that Alfred takes for a repeat and the user wasn't asked about. */
function checkOffer(store: TicketStore, repo: string) {
  const { all, waiting, open } = kept(store, repo);
  const second = all.find(({ like, asked }) => like && !asked);
  if (!second?.like) return null;
  store.putCorrection(repo, { ...second, asked: true });
  const first = all.find(({ id }) => id === second.like?.id);
  const both = [first, second];
  const adds = waiting.filter((one) => both.includes(one));
  const there = both.flatMap((one, i) => (one && adds.includes(one) ? [] : [i + 1]));
  const cases = sideBySide([first ? rowOf(first) : second.like, rowOf(second)], second.kind);
  const say = `You may have corrected the same kind of mistake before.\n\n${cases}\n\nIf they are the same, file this ticket for a check that catches it. If not, cancel it.`;
  const draft = checkDraft(second.kind, cases, { rows: adds.map(rowOf), there, after: open });
  return { say, drafts: [draft], adds: [...new Set([...adds, second])].map(({ id }) => id) };
}

/**
 * What the user is asked once `done` is filed, as the request that takes its place, in the transaction
 * that ends it; null when there is nothing to ask.
 */
export function nextOffer(
  store: TicketStore,
  done: AlfredRequest,
  at: string,
): AlfredRequest | null {
  const { repo, id, revises, filed, log_next = false } = done;
  const offer =
    (log_next ? logOffer(store, repo, true) : null) ??
    checkOffer(store, repo) ??
    logOffer(store, repo, false);
  if (!offer) return null;
  const { say, drafts, ...more } = offer;
  const numbers = Object.values(filed).sort((a, b) => a - b);
  const ended = `${revises === null ? "Filed" : "Changed"} ${waitsFor(numbers)}.`;
  const after = { request: id, revises, filed: numbers };
  return { ...offered(done, { say: `${ended} ${say}`, drafts, at }), ...more, after };
}
