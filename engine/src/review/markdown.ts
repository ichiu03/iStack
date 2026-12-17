// Reading the ticket and the PR body: the ticket's done criteria (Alfred's ticket schema and the
// issue form both write `- [ ] <outcome>. Check: <check>`), its goal, and the PR body's "Done
// criteria and proof" rows with the tests, CI steps and screenshots they name. Plain text in, plain
// data out; nothing here trusts or renders the text.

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
  String.raw`${PATH}(?:[\w.-]{1,100}\.(?:test|spec)\.ts|test-[\w-]{1,100}\.sh)\b`,
  "g",
);
const SCREENSHOT = new RegExp(String.raw`${PATH}[\w.-]{1,100}\.png\b`, "gi");
const SPAN = /`([^`\n]{3,120})`/g;

/** The text without HTML comments (the templates' hints); one left open runs to the end, as in HTML. */
function withoutComments(text: string): string {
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

/** The body as lines, without HTML comments. */
const lines = (body: string) => withoutComments(body).replace(/\r\n?/g, "\n").split("\n");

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

/** Top-level list items, each with its indented lines (sub-items, wrapped text) joined on. */
function listItems(section: string[]): string[] {
  const items: string[][] = [];
  let open = false;
  for (const line of section) {
    const item = TOP_ITEM.exec(line);
    if (item) items.push([item[1] ?? ""]);
    else if (open && /^\s+\S/.test(line)) items.at(-1)?.push(line);
    open = item !== null || (open && (line.trim() === "" || /^\s/.test(line)));
  }
  return items.map((parts) => squash(parts.join(" ")));
}

/** The first table's body rows, cells joined with " | "; a row followed by the rule is its header. */
function tableRows(section: string[]): string[] {
  const start = section.findIndex((line) => line.trimStart().startsWith("|"));
  if (start < 0) return [];
  const table: string[] = [];
  for (const line of section.slice(start)) {
    if (!line.trimStart().startsWith("|")) break;
    table.push(line.trim());
  }
  const body = TABLE_RULE.test(table[1] ?? "") ? table.slice(2) : table;
  return body
    .filter((row) => !TABLE_RULE.test(row))
    .map((row) => squash(row.replace(/^\||\|$/g, "")));
}

/** The ticket's done criteria, numbered C1, C2, … in order. */
export function parseCriteria(issueBody: string): Criterion[] {
  return listItems(section(issueBody, "### Done criteria") ?? []).map((item, i) => {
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

/**
 * The PR body's "Done criteria and proof" rows: its first table's rows if it has a table, else its
 * top-level list items.
 */
export function proofRows(prBody: string): string[] {
  const lines = section(prBody, "## Done criteria and proof") ?? [];
  const rows = tableRows(lines);
  return rows.length > 0 ? rows : listItems(lines);
}

/** The PR body's "Test changes" section, as written. */
export const testChanges = (prBody: string) =>
  (section(prBody, "## Test changes") ?? []).join("\n").trim();

/** Markup a row may start with: list marks, bold, a table cell's bar. */
const LEAD = /^[\s*_#|>-]*((?:C[1-9][0-9]*)(?:\s*(?:,|&|\/|and)\s*C[1-9][0-9]*)*)\b/;

/** The criterion numbers a row starts with ("C2, C3: …"); ones it mentions later don't count. */
const leadingIds = (row: string) => LEAD.exec(row)?.[1] ?? "";

/**
 * The row marks its criterion inconclusive: the word as its own status, at the row's start (after
 * its criterion numbers), after a full stop, colon or table bar, or in bold; not in passing.
 */
export const markedInconclusive = (row: string) =>
  /(?:^[\s*_|-]*|[.:|]\s*|\*\*)inconclusive\b/i.test(row.replace(LEAD, ""));

/**
 * Each criterion's row: the rows that start with its number (`C2`) when any row starts with one,
 * else the row in the same place (the first row for C1). `byId` says which.
 */
export function matchRows(criteria: Criterion[], rows: string[]) {
  const named = (row: string) => [...leadingIds(row).matchAll(/C[1-9][0-9]*/g)].map((m) => m[0]);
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
