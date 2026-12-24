// The user's corrections, as Alfred words them: each becomes a row for `docs/mistakes.md`, which the
// ticket it came with carries to the worker, and the second of a kind becomes a draft ticket for a
// check. Nothing here writes: rows and tickets are drafts until the user's yes. See
// docs/architecture.md, "Corrections".
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { MISTAKES_FILE, type Row, readRows, rowLine } from "../mistakes.ts";
import type { AlfredRequest, Draft } from "./rows.ts";

/** A correction as Alfred says it, in public words: never the user's own. */
export interface Correction {
  what: string;
  /** What the user wants instead. */
  fix: string;
  /** A few words that name the kind of mistake. */
  kind: string;
  /** What it concerns, from the repo's root. */
  files: string[];
  /** The ticket the user names; null when they name none. */
  ticket: number | null;
  /** Which of the mistakes he was shown is of the same kind, from 1: his guess, for the user to judge. */
  like: number | null;
}

/** Two mistakes that Alfred takes for the same kind. */
export interface Repeat {
  kind: string;
  first: Row;
  second: Row;
}

/** The file is the repo's own text, so a larger one is no log. */
const MOST_BYTES = 1024 * 1024;
/** The most rows Alfred is shown: the newest. */
const SHOWN = 60;

/**
 * The mistakes Alfred compares a correction with: the file's rows in `clone`, then those filed since
 * that aren't in it yet. Null when the repo keeps no such file: then nothing is logged.
 */
export async function pastMistakes(clone: string, filed: readonly Row[]): Promise<Row[] | null> {
  const path = join(clone, MISTAKES_FILE);
  const about = await lstat(path).catch(() => null);
  if (!about?.isFile() || about.size > MOST_BYTES) return null;
  const rows = readRows(await readFile(path, "utf8"));
  const known = new Set(rows.map(({ what }) => what));
  return [...rows, ...filed.filter(({ what }) => !known.has(what))].slice(-SHOWN);
}

/** A correction's row; `by` says how the user made it. */
export function rowOf(said: Correction, by: string, at: Date): Row {
  const files = said.files.map((one) => `\`${one}\``).join(", ");
  const parts = [said.what, files && `In ${files}.`, `Fix: ${said.fix}`];
  return {
    ...{ date: at.toISOString().slice(0, 10), what: parts.filter(Boolean).join(" "), by },
    check: said.like
      ? "a second of its kind: a check is suggested"
      : "none yet: the first of its kind",
  };
}

/** How the user made the correction, naming the ticket it is about; `#T01` is the draft they changed. */
export function madeBy({ revises, drafts }: AlfredRequest, ticket: number | null): string {
  if (revises !== null) return `the user, sending back #${revises}`;
  if (ticket) return `the user, on #${ticket}`;
  return drafts.length ? "the user, changing the plan for #T01" : "the user, telling Alfred";
}

/** `row` with the number each draft it names was filed under. */
export const numbered = (row: Row, filed: Record<string, number>): Row => ({
  ...row,
  by: row.by.replace(/#T(\d\d)/, (draft, at) => (filed[at] ? `#${filed[at]}` : draft)),
});

const body = (sections: Record<string, string>) =>
  Object.entries(sections)
    .map(([name, text]) => `### ${name}\n${text}`)
    .join("\n\n");

/** The ticket for a correction that came with no other work: only its row, which `withRows` adds. */
export const logDraft = ({ kind }: Correction): Draft => ({
  ...{ title: `Log a mistake: ${kind}`, type: "docs" },
  body: body({
    Goal: `\`${MISTAKES_FILE}\` has the mistake the user corrected.`,
    Why: "A mistake that is written down shows when it is made again, and then earns a check.",
    "Done criteria": `- [ ] Nothing but \`${MISTAKES_FILE}\` changes. Check: the PR's list of files.`,
    ...{ Risk: "low", "Risk reason": "Docs only. Can be undone.", "Depends on": "none" },
    ...{ Size: "S", Complexity: "low" },
  }),
});

const one = ({ date, by, what }: Row) => `${date}, ${by}: ${what}`;

/** Both cases, one under the other, for the user to say whether they are the same mistake. */
export const sideBySide = ({ kind, first, second }: Repeat): string =>
  [`Both look like this: ${kind}.`, `1. ${one(first)}`, `2. ${one(second)}`].join("\n");

/** The draft ticket for a check on a mistake made twice; `after` is what must merge before it. */
export const checkDraft = (repeat: Repeat, after: number | null): Draft => ({
  ...{ title: `Add a check for: ${repeat.kind}`, type: "chore" },
  body: body({
    Goal: `A check catches this mistake before the user has to: ${repeat.kind}.`,
    Why: [
      "The user corrected it twice, so it gets a check, not another line of advice.",
      sideBySide(repeat),
      `Out of scope: the words of \`AGENTS.md\`, \`CLAUDE.md\`, a skill or a playbook, and everything in \`vendor/pstack\`. If one should change too, list it as a draft ticket.`,
    ].join("\n\n"),
    "Done criteria": [
      "- [ ] A lint rule, a hook or a test catches this kind of mistake. Check: the PR names it, and CI or the hook runs it.",
      "- [ ] It fails on the real mistake, as it was made in case 2, and passes once that is put right. Check: both outputs, under Evidence in the PR.",
      `- [ ] The Check column of both cases in \`${MISTAKES_FILE}\` names the check. Check: read the two rows.`,
    ].join("\n"),
    ...{ Risk: "medium", "Risk reason": "Any test change is medium. Can be undone." },
    ...{ "Depends on": after ? `#${after}` : "none", Size: "S", Complexity: "medium" },
  }),
});

/** What the user's correction adds to the request whose drafts Alfred answered with it. */
export function withCorrection(
  request: AlfredRequest,
  { drafts, mistake }: { drafts: Draft[]; mistake: Correction | null },
  past: readonly Row[],
  at: Date,
): Pick<AlfredRequest, "drafts" | "mistakes" | "repeats"> {
  const { mistakes = [], repeats = [] } = request;
  if (!mistake) return { drafts, mistakes, repeats };
  const second = rowOf(mistake, madeBy(request, mistake.ticket), at);
  const first = past[(mistake.like ?? 0) - 1];
  const repeat = first && { kind: mistake.kind, first, second };
  const rows = [...mistakes, second];
  if (drafts.length) {
    return { drafts, mistakes: rows, repeats: repeat ? [...repeats, repeat] : repeats };
  }
  return {
    drafts: [repeat ? checkDraft(repeat, null) : logDraft(mistake)],
    mistakes: rows,
    repeats,
  };
}

/** What to ask the user once a request with repeats is filed: both cases, and a check's draft for each. */
export function asksForCheck({ repeats = [], revises, filed }: AlfredRequest) {
  if (repeats.length === 0) return null;
  const all = repeats.map((one) => ({ ...one, second: numbered(one.second, filed) }));
  const numbers = Object.values(filed).map((number) => `#${number}`);
  const say = [
    `${revises === null ? "Filed" : "Changed"} ${numbers.join(", ")}. You may have corrected the same kind of mistake before.`,
    ...all.map(sideBySide),
    "If they are the same, file this ticket for a check that catches it. If not, cancel it.",
  ];
  const drafts = all.map((one) => checkDraft(one, revises ?? filed["01"] ?? null));
  return { say: say.join("\n\n"), drafts };
}

/** `body` with `text` at the end of the section under `heading`. */
function addTo(body: string, heading: string, text: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => line.trim().toLowerCase() === heading.toLowerCase());
  const next = lines.findIndex((line, i) => i > start && /^#{1,3}\s/.test(line));
  let end = next < 0 ? lines.length : next;
  while (lines[end - 1]?.trim() === "") end -= 1;
  return [...lines.slice(0, end), ...text.split("\n"), ...lines.slice(end)].join("\n");
}

/** A ticket's body that also has its worker log these mistakes, each row word for word. */
export function withRows(body: string, rows: readonly Row[]): string {
  const lines = rows.map(rowLine).filter((line) => !body.includes(line));
  if (lines.length === 0) return body;
  const why = `\nMistakes to log, each a row at the end of \`${MISTAKES_FILE}\`:\n${lines.join("\n")}`;
  const done = `- [ ] \`${MISTAKES_FILE}\` ends with the rows under Why, word for word. Check: read its last lines.`;
  const told = addTo(body, "### Why", why);
  return told.includes(done) ? told : addTo(told, "### Done criteria", done);
}
