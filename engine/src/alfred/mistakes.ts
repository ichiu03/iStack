// The user's corrections: what Alfred may say of them in public, and the two tickets the engine writes
// from them. One logs the rows that wait for `docs/mistakes.md`, one asks for a check on a mistake made
// twice, by the user's word or the final check's (found-twice.ts). Both are drafts until the user's yes. See docs/architecture.md, "Corrections".
import { lstatSync } from "node:fs";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { noPaths } from "../conductor/review-words.ts";
import { findSecret } from "../conductor/secrets.ts";
import type { TicketStore } from "../conductor/store.ts";
import { MISTAKES_FILE, type Row, readRows, rowLine, shortRow } from "../mistakes.ts";
import { BLOCK, LINE, plain } from "../review/plain.ts";
import { STOPS_IN_ORDER } from "../work-skills.ts";
import type { Drafted } from "./answer.ts";
import { type Correction, type KeptCorrection, rowOf } from "./correction-rows.ts";
import { type Found, foundTwice } from "./found-twice.ts";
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
    // One not read yet is open, and so is one that only lost its label.
    const over = ticket?.github === "closed" || ticket?.github === "gone";
    return over ? "closed" : "open";
  };
  const open = all.flatMap(({ tickets = [] }) => tickets).filter((one) => now(one) === "open");
  const waits = ({ tickets = [], logged }: Correction) =>
    !logged && tickets.every((one) => now(one) === "closed");
  return { all, waiting: all.filter(waits), open };
}

/**
 * What Alfred compares a correction with: the log's `rows`, then those kept that are in neither it nor
 * `request`. Notes which of those kept are in it: how their ticket ended may never reach iStack.
 */
export function pastMistakes(
  store: TicketStore,
  { repo, mistakes = [] }: Pick<AlfredRequest, "repo" | "mistakes">,
  rows: Row[],
): Past[] {
  const known = new Set(rows.map(({ what }) => what));
  for (const one of store.corrections(repo)) {
    const logged = known.has(rowOf(one).what);
    if (logged !== Boolean(one.logged)) store.putCorrection(repo, { ...one, logged });
  }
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
 * Text without what a reader can't see: zero-width and tag characters could carry words to the worker who gets
 * the ticket that the user never saw.
 */
export const visible = (text: string): string => text.replace(/\p{Cf}/gu, "");

/** A path from the repo's root, with nothing in it that could end the code mark it goes in. */
export const IN_REPO = /^(?!.*\.\.)[\w.@-]+(\/[\w.@-]+)*\/?$/;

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

/** How they made one that is about no ticket. */
const BY_WORD = "the user, telling Alfred";

/** How the user made a correction, naming the ticket it is about. */
function madeBy({ revises, log }: AlfredRequest, ticket: number | null, logs: boolean): string {
  if (revises !== null) return `the user, sending back #${revises}`;
  if (ticket) return `the user, on #${ticket}`;
  return log || logs ? BY_WORD : "the user, changing the plan for #T01";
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
      Goal: `\`${MISTAKES_FILE}\` has the mistakes that were caught.`,
      Why: [
        "A mistake that is written down shows when it is made again, and then earns a check.",
        `Each is a row at the end of the table, word for word:\n${mistakes.map((one) => rowLine(rowOf(one))).join("\n")}`,
      ].join("\n\n"),
      "Done criteria": `- [ ] \`${MISTAKES_FILE}\` ends with the rows under Why, word for word, and nothing else changes. Check: the PR's diff.`,
      "Proof wanted": "The PR's diff, with those rows in it.",
      ...{ Risk: "low", "Risk reason": "Docs only. Can be undone.", "Depends on": waitsFor(after) },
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

/** What a request for a check knows of the log: its two rows that wait, and the cases that are in it. */
type OfCheck = Pick<AlfredRequest, "mistakes" | "adds" | "fills">;

const TO_ADD = "To add at the end of the log's table:";

/** `body` with `text` as the last of its section `name`. */
function endOf(body: string, name: string, text: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex(
    (line) => line.trim().toLowerCase() === `### ${name}`.toLowerCase(),
  );
  const next = lines.findIndex((line, i) => i > start && /^#{1,3}\s/.test(line));
  const end = next < 0 ? lines.length : next;
  const before = lines.slice(0, end).join("\n").trimEnd();
  return [`${before}${text}`, lines.slice(end).join("\n")].filter(Boolean).join("\n\n");
}

/**
 * The ticket for a check with what the engine writes in it: the rows that wait, and the done criteria for
 * the log. Whatever Alfred made of those is replaced, so a row that counts as added is in the ticket.
 */
function withRows(draft: Draft, { mistakes = [], adds = [], fills = [] }: OfCheck): Draft {
  const rows = mistakes
    .filter(({ id }) => id && adds.includes(id))
    .map((one) => rowLine({ ...rowOf(one), check: ITS_NUMBER }));
  const criterion = (text: string) => `- [ ] ${text} Check: the PR's diff.`;
  const add = criterion(
    `The table in \`${MISTAKES_FILE}\` ends with the rows under Why, word for word.`,
  );
  const fill = criterion(
    `The row of case ${fills.join(" and of case ")} in \`${MISTAKES_FILE}\` has ${ITS_NUMBER} in its Check column.`,
  );
  const his = draft.body
    .split("\n")
    .filter((line) => ![TO_ADD, add, fill].includes(line.trim()) && readRows(line).length === 0)
    .join("\n");
  const why = rows.length ? `\n\n${TO_ADD}\n${rows.join("\n")}` : "";
  const done = [...(rows.length ? [add] : []), ...(fills.length ? [fill] : [])];
  const body = endOf(his, "Why", why);
  return { ...draft, body: endOf(body, "Done criteria", done.map((one) => `\n${one}`).join("")) };
}

/** The drafts of a request for a check, whose first is that ticket. */
const firstWithRows = (drafts: Draft[], about: OfCheck): Draft[] =>
  drafts.map((one, i) => (i === 0 ? withRows(one, about) : one));

/** Two cases of what looks like one mistake, and who caught both. */
interface Twice {
  kind: string;
  cases: [Row, Row];
  by: "user" | "check";
}

/** What there is to say of it, by who caught it: to the user, and in the ticket. */
const CAUGHT = {
  user: {
    say: "You may have corrected the same kind of mistake before.",
    why: "The user corrected it twice",
  },
  check: {
    say: "The final check may have found the same kind of mistake on two tickets.",
    why: "The final check found it on two tickets",
  },
};

/** The ticket for a check on a mistake made twice; `after` are the open ones that write in the log too. */
const checkDraft = ({ kind, by }: Twice, cases: string, about: OfCheck, after: number[]): Draft =>
  withRows(
    {
      ...{ title: `Add a check for: ${kind}`, type: "chore" },
      body: body({
        Goal: `This mistake can't be made again, or a check catches it before the user has to: ${kind}.`,
        Why: [`${CAUGHT[by].why}, so it gets a check, not another line of advice.`, cases].join(
          "\n\n",
        ),
        "Done criteria": [
          `- [ ] This kind of mistake is stopped by the first of these that works: ${STOPS_IN_ORDER}. Check: the PR names the one it took and, for each before it, why that can't work here.`,
          "- [ ] It fails on the real mistake, as it was made in case 2: the compiler, lint or a test refuses that, and passes once it is put right. Check: both outputs, under Evidence in the PR.",
        ].join("\n"),
        "Proof wanted":
          "The real output of what refuses it (the compiler, lint or a test) on case 2, and of the same passing once that is put right.",
        Limits:
          "Out of scope: the words of `AGENTS.md`, `CLAUDE.md`, a skill or a playbook, everything in `vendor/pstack`, and a redesign that reaches far past the files of both cases: take the next that works here. If one should change too, list it as a draft ticket.",
        ...{ Risk: "medium", "Risk reason": "Any test change is medium. Can be undone." },
        "Depends on": waitsFor(after),
      }),
    },
    about,
  );

/** As many of `waiting` as one log ticket shows whole with `beside`, from the first on. */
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

/** The request's corrections as he lists them now, each with what is known of it already. */
function listed(
  request: AlfredRequest,
  said: SaidMistake[],
  { past, at, log }: { past: readonly Past[]; at: Date; log: boolean },
): Listed {
  const was = said.map(({ entry }) => request.mistakes?.[(entry ?? 0) - 1]);
  /** The match one had with another of the list, which he isn't shown among the `past`. */
  const matched = (like: Correction["like"] = null) =>
    like?.id && was.some((one) => one?.id === like.id) ? like : null;
  return said.map(({ entry: _, like, ...one }, i) => {
    const old = was[i];
    const by = old && old.ticket === one.ticket ? old.by : madeBy(request, one.ticket, log);
    const match = past[(like ?? 0) - 1] ?? matched(old?.like);
    return { ...old, ...one, date: old?.date ?? today(at), by, like: match };
  });
}

/** Whether the request is only the log's: one that began so, or an answer with nothing but mistakes. */
const isLog = (request: AlfredRequest, { drafts, mistakes, log }: Drafted) =>
  request.log || (drafts.length === 0 && (log || Boolean(mistakes?.length)));

/** The kept ones that wait, among those he was shown, at these numbers. */
const waitingAt = (past: readonly Past[], at: number[]) =>
  at.flatMap((one) => (past[one - 1]?.waits ? (past[one - 1]?.id ?? []) : []));

type Listed = NonNullable<AlfredRequest["mistakes"]>;

/** The kept ones that the list no longer has. */
const missing = (before: Listed, now: Listed) =>
  before.flatMap(({ id }) => (id && !now.some((one) => one.id === id) ? id : []));

/**
 * The request's drafts and corrections with what Alfred answered. A request that only logs has the
 * engine's own draft, made anew from the list each time, so what the user takes out is gone; with an
 * empty list it has none. As it begins, those that wait join the list. A check's has its rows from it.
 */
export function withMistakes(
  request: AlfredRequest,
  answer: Drafted,
  { past, at, store }: { past: readonly Past[]; at: Date; store: TicketStore },
): Noted {
  const { drafts, mistakes: said, log: asks, drop } = answer;
  const before = request.mistakes ?? [];
  const log = isLog(request, answer);
  const own = said ? listed(request, said, { past, at, log }) : before;
  const gone = waitingAt(past, drop);
  const dropped = [...(request.dropped ?? []), ...gone, ...missing(before, own)];
  if (!log) {
    const made = request.fills ? firstWithRows(drafts, { ...request, mistakes: own }) : drafts;
    return { drafts: made, mistakes: own, dropped, log_next: request.log_next || asks };
  }
  const { waiting, open } = kept(store, request.repo);
  const fresh = waiting.filter(({ id }) => past.some((one) => one.id === id) && !gone.includes(id));
  const mistakes = request.log ? own : [...fitting(fresh, own), ...own];
  return { drafts: mistakes.length ? [logDraft(mistakes, open)] : [], mistakes, dropped, log };
}

/** The ticket of a request that has ended with one on GitHub; none while it goes on or is looked up. */
const endedWith = ({ phase, work, filed }: AlfredRequest) =>
  work === null && (phase === "filed" || phase === "cancelled") ? filed["01"] : undefined;

/** How a correction was made, with the number a draft it names got; one with no known number isn't named. */
function numbered(by: string, filed: Record<string, number>): string {
  const [draft, at = ""] = /#T(\d\d)/.exec(by) ?? [];
  if (!draft) return by;
  return filed[at] ? by.replace(draft, `#${filed[at]}`) : BY_WORD;
}

/**
 * Keeps what a request that has just stopped says of the corrections: those the user dropped or
 * reworded at once, its own once it has ended with a ticket on GitHub, or `maybe` with one.
 */
export function keepMistakes(store: TicketStore, request: AlfredRequest, maybe = false): void {
  const { repo, mistakes = [], dropped = [], adds = [], log, filed } = request;
  for (const id of dropped) store.dropCorrection(id);
  const number = endedWith(request);
  const put = (one: Correction, writes = false) => {
    const tickets = writes && number ? [...(one.tickets ?? []), number] : one.tickets;
    store.putCorrection(repo, { ...one, ...(tickets && { tickets }) });
  };
  const own = mistakes.filter(({ id }) => id || number || maybe);
  for (const one of own) put({ ...one, by: numbered(one.by, filed) }, log);
  const about = store.corrections(repo).filter(({ id }) => adds.includes(id));
  for (const one of about) put(one, true);
}

/**
 * The corrections that wait, as one log ticket: the newest when the user asked for it, which has what
 * they just said; or only new ones once enough of them wait, so none is offered twice unasked.
 */
function logOffer(store: TicketStore, repo: string, asked: boolean) {
  const { waiting, open } = kept(store, repo);
  const fresh = waiting.filter(({ tickets, offered }) => !tickets?.length && !offered);
  if (waiting.length === 0 || !(asked || fresh.length >= MOST_ROWS)) return null;
  const mistakes = fitting(asked ? waiting.toReversed() : fresh)
    .toSorted((a, b) => a.id - b.id)
    .map((one) => ({ ...one, offered: true }));
  for (const one of mistakes) store.putCorrection(repo, one);
  const say = `The mistakes caught so far can go in \`${MISTAKES_FILE}\`, which anyone can read: the rows are below. Tell me what to reword or leave out. If you cancel, they stay in iStack.`;
  return { say, drafts: [logDraft(mistakes, open)], mistakes, log: true };
}

/** What the user is asked of one made twice: the ticket for its check, with both cases side by side. */
function offerCheck(twice: Twice, about: OfCheck & { adds: number[] }, open: number[]) {
  const cases = sideBySide(twice.cases, twice.kind);
  const say = `${CAUGHT[twice.by].say}\n\n${cases}\n\nIf they are the same, file this ticket for a check that catches it. If not, cancel it.`;
  return { say, drafts: [checkDraft(twice, cases, about, open)], ...about };
}

const EXPECTED = /^What should have happened: (.+)$/m;

/** One as a correction, fit for a public file; null when its words aren't. */
function asCorrection({ title, body, category, file, number, at }: Found): Correction | null {
  const expected = EXPECTED.exec(body)?.[1] ?? "do what the ticket asks";
  const texts = [plain(visible(title), 300), plain(visible(expected), 200)];
  if (texts.some(namesPath) || findSecret(texts.join("\n"))) return null;
  const [what = "", fix = ""] = texts.map(inert);
  if (!what || !fix) return null;
  return {
    ...{ date: today(new Date(at)), by: `the final check, on #${number}`, what, fix },
    ...{ kind: category.replaceAll("-", " "), ticket: number },
    files: file && IN_REPO.test(file) ? [file] : [],
    like: null,
  };
}

/** One the final check found on two tickets. Both cases are kept from here on, as corrections are. */
function foundOffer(store: TicketStore, repo: string) {
  const twice = foundTwice(store, repo, asCorrection);
  if (!twice) return null;
  store.askedKind(repo, twice.kind);
  for (const one of twice.cases) store.putCorrection(repo, one);
  const mistakes = store.corrections(repo).slice(-2);
  const [first, last] = twice.cases;
  const about = { mistakes, adds: mistakes.map(({ id }) => id), fills: [] };
  const cases: Twice["cases"] = [rowOf(first), rowOf(last)];
  return offerCheck({ kind: first.kind, cases, by: "check" }, about, kept(store, repo).open);
}

/** The first correction that Alfred takes for a repeat and the user wasn't asked about. */
function checkOffer(store: TicketStore, repo: string) {
  const { all, waiting, open } = kept(store, repo);
  const second = all.find(({ like, asked }) => like && !asked);
  if (!second?.like) return null;
  const now = { ...second, asked: true };
  store.putCorrection(repo, now);
  const first = all.find(({ id }) => id === second.like?.id);
  const both = [first, second];
  const mistakes = waiting
    .filter((one) => both.includes(one))
    .map((one) => (one === second ? now : one));
  const adds = [...new Set([...mistakes, now])].map(({ id }) => id);
  const fills = [first, now].flatMap((one, i) => (one && mistakes.includes(one) ? [] : [i + 1]));
  const cases: Twice["cases"] = [first ? rowOf(first) : second.like, rowOf(second)];
  return offerCheck({ kind: second.kind, cases, by: "user" }, { mistakes, adds, fills }, open);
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
  const { repo, id, revises, filed, logs = false, log_next = false } = done;
  const offer =
    (log_next ? logOffer(store, repo, true) : null) ??
    checkOffer(store, repo) ??
    (logs ? foundOffer(store, repo) : null) ??
    logOffer(store, repo, false);
  if (!offer) return null;
  const { say, drafts, ...more } = offer;
  const numbers = Object.values(filed).sort((a, b) => a - b);
  const ended = `${revises === null ? "Filed" : "Changed"} ${waitsFor(numbers)}.`;
  const after = { request: id, revises, filed: numbers };
  return { ...offered(done, { say: `${ended} ${say}`, drafts, at }), ...more, logs, after };
}
