// Reading the ticket and the PR body: the ticket's done criteria (Alfred's ticket schema and the
// issue form both write `- [ ] <outcome>. Check: <check>`), its goal, and the PR body's "Done
// criteria and proof" rows with the tests, CI steps and screenshots they name. Plain text in, plain
// data out; nothing here trusts or renders the text.
import type { TicketBrief } from "../api.ts";
import { BLOCK, plain } from "./plain.ts";

/** A ticket's done criterion: `C1`, `C2`, … in order, the outcome, and the check it names. */
export interface Criterion {
  id: string;
  text: string;
  check: string | null;
}

/** What a PR row names as proof: test files, screenshots, and code spans that may be CI steps. */
export interface ProofRefs {
  tests: string[];
  screenshots: string[];
  spans: string[];
}

const TOP_ITEM = /^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const TABLE_RULE = /^\|[\s:|-]+$/;
// Paths start only where a path can (not mid-word) and their parts are bounded, so a long run of
// PR text can't make the search backtrack for minutes.
const PATH = String.raw`(?<![\w./-])(?:[\w.-]{1,100}\/){0,20}`;
const TEST_FILE = new RegExp(
  String.raw`${PATH}(?:[\w.-]{1,100}\.(?:test|spec)\.tsx?|test-[\w-]{1,100}\.sh)\b`,
  "g",
);
const SCREENSHOT = new RegExp(String.raw`${PATH}[\w.-]{1,100}\.png\b`, "gi");
const SPAN = /`([^`\n]{3,120})`/g;

/** The text without HTML comments (the templates' hints); one left open runs to the end, as in HTML. */
export function withoutComments(text: string): string {
  let kept = "";
  let at = 0;
  for (;;) {
    const start = text.indexOf("<!--", at);
    if (start < 0) return kept + text.slice(at);
    kept += text.slice(at, start);
    const end = text.indexOf("-->", start + 4);
    if (end < 0) return kept;
    at = end + 3;
  }
}

/** Text whose author can't open or close an HTML comment with it, which would hide what stands after it. */
export const noComment = (text: string): string =>
  text.replace(/<!--/g, "< !--").replace(/-->/g, "-- >");

/** Whether each line is in a fenced code block, its marks included (``` or ~~~, closed by a fence of the same kind and length or more). */
function inFences(all: string[]): boolean[] {
  let fence: string | null = null;
  return all.map((line) => {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence === null) {
      fence = mark ?? null;
      return mark !== undefined;
    }
    const closes = mark?.[0] === fence[0] && mark.length >= fence.length && line.trim() === mark;
    if (closes) fence = null;
    return true;
  });
}

const uncommented = (body: string): string[] =>
  withoutComments(body).replace(/\r\n?/g, "\n").split("\n");

/** The body as lines, without HTML comments or fenced code blocks. */
export function lines(body: string): string[] {
  const all = uncommented(body);
  const inFence = inFences(all);
  return all.filter((_, i) => !inFence[i]);
}

/** The lines under `heading` (`### Goal`), up to the next heading at its level or above; null if none. */
export function section(body: string, heading: string): string[] | null {
  const level = heading.indexOf(" ");
  const all = lines(body);
  const start = all.findIndex((line) => line.trim().toLowerCase() === heading.toLowerCase());
  if (start < 0) return null;
  const next = new RegExp(`^#{1,${level}}\\s`);
  const end = all.findIndex((line, i) => i > start && next.test(line));
  return all.slice(start + 1, end < 0 ? undefined : end);
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** The rows a part of a body holds, and its lines that are in none of them. */
interface Rows {
  rows: string[];
  rest: string[];
}

/** A line that starts a block of its own, so it never goes on with the list item above it. */
const BLOCK_START = /^(?:#{1,6}\s|\||>|(?:[-*_]\s*){3,}$)/;

/**
 * Top-level list items, each with its indented lines (sub-items, wrapped text) joined on, and the
 * lines right after it that aren't indented: Markdown reads those as wrapped text too.
 */
function listItems(section: string[]): Rows {
  const items: string[][] = [];
  const rest: string[] = [];
  let open = false;
  let blank = true;
  for (const line of section) {
    const item = TOP_ITEM.exec(line);
    const empty = line.trim() === "";
    open &&= empty || /^\s/.test(line) || (!blank && !BLOCK_START.test(line));
    if (item) items.push([item[1] ?? ""]);
    else if (open) items.at(-1)?.push(line);
    else rest.push(line);
    open ||= item !== null;
    blank = empty;
  }
  return { rows: items.map((parts) => squash(parts.join(" "))), rest };
}

/** The first table's body rows, cells joined with " | "; a row followed by the rule is its header. */
function tableRows(section: string[]): Rows {
  const isRow = (line: string) => line.trimStart().startsWith("|");
  const start = section.findIndex(isRow);
  if (start < 0) return { rows: [], rest: section };
  const after = section.findIndex((line, i) => i > start && !isRow(line));
  const end = after < 0 ? section.length : after;
  const table = section.slice(start, end).map((line) => line.trim());
  const body = TABLE_RULE.test(table[1] ?? "") ? table.slice(2) : table;
  const rows = body
    .filter((row) => !TABLE_RULE.test(row))
    .map((row) => squash(row.replace(/^\||\|$/g, "")));
  return { rows, rest: [...section.slice(0, start), ...section.slice(end)] };
}

/** One row per heading that starts with a criterion's number (`### C1`), with all that is under it. */
function headedRows(section: string[]): Rows {
  const rows: string[][] = [];
  const rest: string[] = [];
  let under = rest;
  for (const line of section) {
    const heading = /^#{3,6}\s+(.*)$/.exec(line)?.[1];
    if (heading !== undefined) {
      under = leadingIds(heading).length > 0 ? [] : rest;
      if (under !== rest) rows.push(under);
    }
    under.push(heading ?? line);
  }
  return { rows: rows.map((parts) => squash(parts.join(" "))), rest };
}

/** The ticket's done criteria, numbered C1, C2, … in order. */
export function parseCriteria(issueBody: string): Criterion[] {
  return listItems(section(issueBody, "### Done criteria") ?? []).rows.map((item, i) => {
    const at = item.search(/\bCheck:/);
    return {
      id: `C${i + 1}`,
      text: at < 0 ? item : item.slice(0, at).trim(),
      check: at < 0 ? null : item.slice(at + "Check:".length).trim() || null,
    };
  });
}

/** The ticket's goal, in one line. */
export const parseGoal = (issueBody: string) =>
  squash((section(issueBody, "### Goal") ?? []).join(" "));

/** A criterion made plain and length capped, as the evidence page and the window show it. */
export const plainCriterion = ({ id, text, check }: Criterion): Criterion => ({
  id,
  text: plain(text),
  check: check === null ? null : plain(check),
});

/**
 * What a ticket says under `### <name>`, up to the next such heading: all of it, also a code block and any
 * other heading in it. Null for nothing, as GitHub's form or a person puts it.
 */
export function saidUnder(issueBody: string, name: string): string | null {
  const all = uncommented(issueBody);
  const inFence = inFences(all);
  const heads = all.flatMap((line, i) => (!inFence[i] && /^###\s/.test(line) ? [i] : []));
  const at = heads.findIndex((i) => all[i]?.trim().toLowerCase() === `### ${name}`.toLowerCase());
  const said =
    at < 0
      ? ""
      : all
          .slice((heads[at] ?? 0) + 1, heads[at + 1])
          .join("\n")
          .trim();
  return /^(?:none\.?|_No response_)?$/i.test(said) ? null : said;
}

/** What a ticket is for, from its issue's body (null when it was never kept); see TicketBrief. */
export function ticketBrief(issueBody: string | null): TicketBrief {
  const body = issueBody ?? "";
  const goal = plain(parseGoal(body), BLOCK) || null;
  const why = (section(body, "### Why") ?? []).join("\n").trim();
  const more = ["Already known", "Limits"].flatMap((name) => {
    const said = saidUnder(body, name);
    return said === null ? [] : [`${name}:\n${plain(said, BLOCK, true)}`];
  });
  const reasoning = [plain(why, BLOCK, true), ...more].filter(Boolean).join("\n\n") || null;
  const wanted = saidUnder(body, "Proof wanted");
  const done = parseCriteria(body).map(plainCriterion);
  const whole = goal && why && done.length > 0;
  return {
    ...{ goal, reasoning, done },
    ...(wanted !== null && { proof_wanted: plain(wanted, BLOCK, true) }),
    text: whole ? null : plain(body.trim(), BLOCK, true) || null,
  };
}

/** The PR body's "Done criteria and proof" section as rows, by the first layout that gives any. */
function proofSection(prBody: string): Rows {
  const lines = section(prBody, "## Done criteria and proof") ?? [];
  const read = [headedRows, tableRows].map((layout) => layout(lines));
  return read.find(({ rows }) => rows.length > 0) ?? listItems(lines);
}

/**
 * The PR body's "Done criteria and proof" rows: what is under each heading that names a criterion if
 * there are any, else its first table's rows if it has a table, else its top-level list items.
 */
export const proofRows = (prBody: string): string[] => proofSection(prBody).rows;

/** The PR body's "Test changes" section, as written. */
export const testChanges = (prBody: string) =>
  (section(prBody, "## Test changes") ?? []).join("\n").trim();

/** Markup a row may start with (list marks, bold, a table cell's bar), then its criterion numbers. */
const LEAD =
  /^[\s*_#|>-]*((?:C[1-9][0-9]{0,2})(?:\s{0,3}(?:,|&|\/|and|-|\u2013|\u2014)\s{0,3}C[1-9][0-9]{0,2})*)\b/;

/** The criterion numbers a row starts with ("C2, C3: …", "C1–C3: …"); later mentions don't count. */
function leadingIds(row: string): string[] {
  const lead = LEAD.exec(row)?.[1] ?? "";
  const ids: string[] = [];
  for (const [, from, dash, to] of lead.matchAll(
    /C([0-9]+)(?:\s*([-\u2013\u2014])\s*(?=C([0-9]+)))?/g,
  )) {
    ids.push(`C${from}`);
    // A range: the numbers between this one and the next, which the next match adds itself.
    for (let n = Number(from) + 1; dash && n < Math.min(Number(to), Number(from) + 50); n++)
      ids.push(`C${n}`);
  }
  return ids;
}

/** "not", with its short forms, which some write without the apostrophe. */
const SHORT = String.raw`\b(?:do|does|did|is|are|was|were|ca|could|wo|would|has|have|had)n['\u2019]?t`;
const NOT = String.raw`(?:\b(?:not|never|cannot|nothing|nobody|no one|unable to)|${SHORT})`;
const SHOWN = "(?:prove|proves|proved|proven|proof|tested|verified|verify|confirmed|confirm)";

/** A text's words, without the marks around them. */
export const bare = (text: string) => squash(text.replace(/[*_~`]/g, ""));

/** Words that say something isn't proven. */
const DOUBTS = [
  /inconclusive/i,
  /\bun-?(?:prove[nd]|proved|tested|verified|confirmed)\b/i,
  new RegExp(String.raw`${NOT}(?: [\w'\u2019]+){0,3} ${SHOWN}\b`, "i"),
  /\bno (?:proof|evidence)\b/i,
  new RegExp(String.raw`${NOT} (?:yet )?cover(?:s|ed)?\b`, "i"),
  /[\u274c\u2717\u2718]/,
];

/**
 * A result of fail: the word on its own in a cell, or at the end of a sentence or after a mark. Not
 * "seen failing" or "fails on main", with which an honest row says its test was seen to fail.
 */
const FAIL =
  /(?:^|[|:;,.(\u2013\u2014]|\s-)\s{0,9}((?:result |status )?(?:fail(?:s|ed|ing|ure)?|(?:did|does)n['\u2019]?t pass|not pass(?:ed|ing)?))\s{0,9}(?=$|[|;,.)\u2013\u2014]|\s-)/i;

/**
 * What in `text` says something isn't proven, in its own words, in any markup; null for nothing. A
 * false hit only holds the PR for the user; a miss could let what nobody proved count as proven.
 */
export function doubt(text: string): string | null {
  const said = bare(text);
  const found = DOUBTS.map((pattern) => pattern.exec(said)?.[0]).find(Boolean);
  return found ?? FAIL.exec(said)?.[1] ?? null;
}

/** Whether a criterion's row says its part is left for the user's yes, as a worker's brief has it said. */
export const leftForYes = (row: string) =>
  /inconclusive/i.test(row) &&
  /\b(?:waits? for|needs?) (?:the user['\u2019]s|your) yes\b/i.test(bare(row));

/**
 * Each criterion's row: the rows that start with its number (`C2`) when any row starts with one,
 * else the row in the same place (the first row for C1). `byId` says which.
 */
export function matchRows(criteria: Pick<Criterion, "id">[], rows: string[]) {
  const named = leadingIds;
  const ids = new Set(criteria.map((c) => c.id));
  const byId = rows.some((row) => named(row).some((id) => ids.has(id)));
  const claims = new Map<string, string>();
  for (const [i, criterion] of criteria.entries()) {
    const mine = byId ? rows.filter((row) => named(row).includes(criterion.id)) : [rows[i] ?? ""];
    const claim = mine.join(" / ").trim();
    if (claim) claims.set(criterion.id, claim);
  }
  return { byId, claims };
}

/**
 * The PR body's proof for each criterion (`matchRows`), and what is wrong with the section as a whole,
 * which leaves no criterion proven: it has doubts that belong to no criterion, or rows that can't be
 * told apart, being without numbers and not as many as the criteria.
 */
export function readProof(criteria: Pick<Criterion, "id">[], prBody: string) {
  const { rows, rest } = proofSection(prBody);
  const matched = matchRows(criteria, rows);
  const ids = new Set(criteria.map(({ id }) => id));
  const loose = matched.byId
    ? rows.filter((row) => !leadingIds(row).some((id) => ids.has(id)))
    : [];
  const said = [...loose, squash(rest.join(" "))].map(doubt).find((one) => one !== null);
  const uneven = !matched.byId && rows.length > 0 && rows.length !== criteria.length;
  const problem = said
    ? `the PR's proof section says "${plain(said, 60)}" outside the criteria's own rows`
    : uneven
      ? `the PR's proof rows name no criterion numbers, and there are ${rows.length} for ${criteria.length} criteria`
      : null;
  return { ...matched, rows, problem };
}

const unique = (values: string[]) => [...new Set(values)];

/** The test files, screenshots and other code spans a row names. */
export function proofRefs(row: string): ProofRefs {
  const tests = unique([...row.matchAll(TEST_FILE)].map((m) => m[0]));
  const screenshots = unique([...row.matchAll(SCREENSHOT)].map((m) => m[0]));
  const spans = unique([...row.matchAll(SPAN)].map((m) => (m[1] ?? "").trim())).filter(
    (span) => !tests.includes(span) && !screenshots.includes(span),
  );
  return { tests, screenshots, spans };
}
