// The user's corrections: what Alfred may say of them in public, and the two tickets the engine writes
// from them. One logs the rows waiting for `docs/mistakes.md`, one at a time, and one asks for a check
// on a mistake made twice. Both are drafts until the user's yes. See docs/architecture.md, "Corrections".
import { lstatSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { noPaths } from "../conductor/review-words.ts";
import type { TicketStore } from "../conductor/store.ts";
import { FIX, MISTAKES_FILE, type Row, readRows, rowLine, shortRow } from "../mistakes.ts";
import { BLOCK } from "../review/plain.ts";
import type { Correction, KeptCorrection } from "./correction-rows.ts";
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

/** The file is the repo's own text, so a larger one is no log. */
export const MOST_BYTES = 1024 * 1024;
/** What Alfred is shown of the logged mistakes: the newest, each cut to `row` characters. */
const SHOWN = { rows: 60, row: 500, chars: 20_000 };
/** The most characters of rows in one log ticket: the window shows no more than a block of its Why. */
const MOST_LOGGED = BLOCK - 500;

/** A correction as a row of the file. It claims no match: the check's own ticket fills in the last cell. */
export function rowOf({ date, by, what, fix, files, check }: Correction): Row {
  const named = files.length ? ` In ${files.map((one) => `\`${one}\``).join(", ")}.` : "";
  const cell = check ? `none yet: #${check} adds one` : "none yet";
  return { date, what: `${what}${named} ${FIX}${fix}`, by, check: cell };
}

/**
 * The mistakes Alfred compares a correction with: the file's rows in `clone`, then those filed since
 * that aren't in it yet. Null when the repo keeps no such file: then nothing is logged.
 */
export async function pastMistakes(
  clone: string,
  filed: readonly Correction[],
): Promise<Row[] | null> {
  const path = join(clone, MISTAKES_FILE);
  const about = await lstat(path).catch(() => null);
  if (!about?.isFile() || about.size > MOST_BYTES) return null;
  const rows = readRows(await readFile(path, "utf8"));
  const known = new Set(rows.map(({ what }) => what));
  const all = [...rows, ...filed.map(rowOf).filter(({ what }) => !known.has(what))];
  const shown = all.slice(-SHOWN.rows).map((row) => shortRow(row, SHOWN.row));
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

/** The ticket that logs these mistakes and nothing else; `after` are the log tickets still open. */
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

const told = (row: Row) => {
  const { date, by, what } = shortRow(row, SHOWN.row);
  return inert(`${date}, ${by}: ${what}`);
};

/** Both cases, one under the other, for the user to say whether they are the same mistake. */
const sideBySide = (first: Row, second: Correction): string =>
  [
    `Both look like this: ${second.kind}.`,
    ...[`1. ${told(first)}`, `2. ${told(rowOf(second))}`],
  ].join("\n");

/** The ticket for a check on a mistake made twice; `after` are the tickets that log the two. */
const checkDraft = (cases: string, kind: string, after: number[]): Draft => ({
  ...{ title: `Add a check for: ${kind}`, type: "chore" },
  body: body({
    Goal: `A check catches this mistake before the user has to: ${kind}.`,
    Why: [
      "The user corrected it twice, so it gets a check, not another line of advice.",
      cases,
      "Out of scope: the words of `AGENTS.md`, `CLAUDE.md`, a skill or a playbook, and everything in `vendor/pstack`. If one should change too, list it as a draft ticket.",
    ].join("\n\n"),
    "Done criteria": [
      "- [ ] A lint rule, a hook or a test catches this kind of mistake. Check: the PR names it, and CI or the hook runs it.",
      "- [ ] It fails on the real mistake, as it was made in case 2, and passes once that is put right. Check: both outputs, under Evidence in the PR.",
      `- [ ] The Check column of both cases in \`${MISTAKES_FILE}\` names the check. A case with no row there yet is logged by a later ticket: leave it. Check: read the rows.`,
    ].join("\n"),
    ...{ Risk: "medium", "Risk reason": "Any test change is medium. Can be undone." },
    ...{ "Depends on": waitsFor(after), Size: "S", Complexity: "medium" },
  }),
});

/** The log tickets the user can still see open. */
function openLogs(store: TicketStore, repo: string): Set<number> {
  const logs = store.corrections(repo).flatMap(({ log }) => log ?? []);
  const open = (number: number) => {
    const ticket = store.ticket(repo, number);
    return ticket?.state !== "merged" && ticket?.github === "open";
  };
  return new Set(logs.filter(open));
}

/**
 * The request's drafts and corrections with what Alfred answered. A request that only logs has the
 * engine's own draft, made anew from the list each time, so what the user takes out is gone; with an
 * empty list it has none.
 */
export function withMistakes(
  request: AlfredRequest,
  { drafts, mistakes: said }: { drafts: Draft[]; mistakes: SaidMistake[] | null },
  { past, at, store }: { past: readonly Row[]; at: Date; store: TicketStore },
): Pick<AlfredRequest, "drafts" | "mistakes" | "log"> {
  const before = request.mistakes ?? [];
  const log = request.log || drafts.length === 0;
  const mistakes =
    said?.map(({ entry, like, ...one }) => {
      const was = before[(entry ?? 0) - 1];
      const same = was?.ticket === one.ticket;
      const by = was && same ? was.by : madeBy(request, one.ticket, log);
      const match = past[(like ?? 0) - 1] ?? null;
      return { ...was, ...one, date: was?.date ?? today(at), by, like: match };
    }) ?? before;
  if (!log) return { drafts, mistakes };
  const after = [...openLogs(store, request.repo)];
  return { drafts: mistakes.length ? [logDraft(mistakes, after)] : [], mistakes, log };
}

/** The phases that end a request some of whose drafts are on GitHub; after a failure it goes on. */
const OVER = ["filed", "cancelled"];

/**
 * Keeps the corrections of a request that has just ended with a ticket on GitHub, and what became of
 * those kept before. One that failed part-way, or whose filed tickets are still looked up, isn't over.
 */
export function keepMistakes(store: TicketStore, request: AlfredRequest): void {
  const { repo, mistakes = [], log, check, filed, phase, work } = request;
  const number = filed["01"];
  if (number === undefined || work || !OVER.includes(phase)) return;
  for (const one of mistakes) {
    const by = one.by.replace(/#T(\d\d)/, (draft, at) => (filed[at] ? `#${filed[at]}` : draft));
    store.keepCorrection(repo, { ...one, by, ...(log && { log: number }) });
  }
  if (check) store.changeCorrection(check, { check: number });
}

/** As many of the corrections as one log ticket shows whole, the oldest first; at least one. */
function fitting(waiting: KeptCorrection[]): KeptCorrection[] {
  let left = MOST_LOGGED;
  const over = waiting.findIndex((one) => {
    left -= rowLine(rowOf(one)).length;
    return left < 0;
  });
  return over < 0 ? waiting : waiting.slice(0, Math.max(1, over));
}

/** The corrections that wait for a row, as one log ticket, unless one is still open. */
function logOffer(store: TicketStore, repo: string, open: Set<number>) {
  const waiting = store.corrections(repo).filter(({ log }) => log === undefined);
  if (waiting.length === 0 || open.size > 0) return null;
  const taken = fitting(waiting);
  for (const { id } of taken) store.dropCorrection(id); // the new request has them now
  const mistakes = taken.map(({ id: _, ...one }) => one);
  const say = `What you corrected can go in \`${MISTAKES_FILE}\`, which anyone can read: the rows are below. Tell me what to reword or leave out. Cancel logs none of them.`;
  return { say, drafts: [logDraft(mistakes, [])], mistakes, log: true };
}

/** The first correction that Alfred takes for a repeat and the user wasn't asked about. */
function checkOffer(store: TicketStore, repo: string, open: Set<number>) {
  const all = store.corrections(repo);
  const second = all.find(({ like, asked }) => like && !asked);
  if (!second?.like) return null;
  store.changeCorrection(second.id, { asked: true });
  const first = second.like;
  const isFirst = (one: Correction) => shortRow(rowOf(one), SHOWN.row).what === first.what;
  const after = all
    .filter((one) => one.id === second.id || isFirst(one))
    .flatMap(({ log }) => (log && open.has(log) ? [log] : []));
  const cases = sideBySide(first, second);
  const say = `You may have corrected the same kind of mistake before.\n\n${cases}\n\nIf they are the same, file this ticket for a check that catches it. If not, cancel it.`;
  return { say, drafts: [checkDraft(cases, second.kind, after)], check: second.id };
}

/**
 * What the user is asked once `done` is filed, as the request that takes its place, in the transaction
 * that ends it; null when nothing waits.
 */
export function nextOffer(
  store: TicketStore,
  done: AlfredRequest,
  at: string,
): AlfredRequest | null {
  const { repo, id, revises, filed } = done;
  const open = openLogs(store, repo);
  const offer = logOffer(store, repo, open) ?? checkOffer(store, repo, open);
  if (!offer) return null;
  const { say, drafts, ...more } = offer;
  const numbers = Object.values(filed).sort((a, b) => a - b);
  const ended = `${revises === null ? "Filed" : "Changed"} ${waitsFor(numbers)}.`;
  const after = { request: id, revises, filed: numbers };
  return { ...offered(done, { say: `${ended} ${say}`, drafts, at }), ...more, after };
}
