// A draft made of what an agent reported: its checks, and what the engine itself reads off it for the
// user. The agent's words led to it, and Alfred read them, so neither is taken at its word: what decides
// how a ticket is run (its labels, what it waits for, the tests it may change) is always said, and a
// text that could say one thing to the user and another to iStack is turned down.
import { createHash } from "node:crypto";
import { CAPS, clean, draftProblem, object, TYPES, text, unquoted } from "../alfred/answer.ts";
import { labelOf, labelsAfter, PREFIXES } from "../alfred/filing.ts";
import type { Base, Draft, Labels } from "../alfred/rows.ts";
import { shownTests } from "../conductor/named-tests.ts";
import { noPaths } from "../conductor/review-words.ts";
import { saysOneWay } from "../conductor/risk.ts";
import { findSecret } from "../conductor/secrets.ts";
import { ticketsNamed } from "../conductor/waits.ts";
import { section } from "../review/markdown.ts";
import { type Schema, schemaErrors } from "../review/result.ts";
import type { Problem } from "./rows.ts";

const WHAT = 1500;

const DRAFT = object(
  { title: text(CAPS.title), type: { type: "string", enum: TYPES }, body: text(CAPS.body) },
  ["title", "body"],
);
const orNull = (type: "object" | "string", schema: Schema): Schema => ({
  ...schema,
  type: [type, "null"],
});

/** What Alfred answers in: `same_as` names an open ticket (`#12`) or another problem (`P3`). */
export const DRAFT_SCHEMA: Schema = object(
  { what: text(WHAT), same_as: orNull("string", text(20)), draft: orNull("object", DRAFT) },
  ["what", "same_as", "draft"],
);

interface Raw {
  what: string;
  same_as: string | null;
  draft: Draft | null;
}

/** His answer: a draft, what the problem is the same as, why he drafts nothing, or what is wrong with it. */
export type Written =
  | { draft: Draft; what: string }
  | { same: number | string }
  | { nothing: string }
  | { wrong: string };

export interface DraftTerms {
  /** The ticket to change; null for a new one. */
  base: Base | null;
  folders: string[];
  /** What `same_as` may say, and what each stands for: an open ticket's number, or a problem's id. */
  others: Map<string, number | string>;
}

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;

/**
 * The text without what GitHub doesn't show, but for what the ticket has already. What is left when one
 * comment goes may make another.
 */
function withoutHidden(body: string, known: string): string {
  for (let [kept, was] = [body, ""]; ; ) {
    was = kept;
    kept = was.replace(COMMENT, (one) => (known.includes(one) ? one : ""));
    if (kept === was) return kept;
  }
}

/** Untrusted text for a draft: plain, with nothing hidden and no path of this Mac. */
function safe(raw: string, max: number, { base, folders }: DraftTerms, block = false): string {
  const known = base ? `${base.title}\n${base.body}` : "";
  return noPaths(withoutHidden(clean(raw, max, folders, block), known), known).trim();
}

/** The sections iStack or the filing script reads something off. */
const READ = [...Object.values(PREFIXES), "Risk reason", "Depends on", "Waits for"];

/** A section that is there twice, or only in a code block: what reads it could each find another. */
function unclear(body: string): string | null {
  const lines = body.split("\n").map((line) => line.trim().toLowerCase());
  for (const name of READ) {
    const heading = `### ${name}`;
    const count = lines.filter((line) => line === heading.toLowerCase()).length;
    if (count > 1) return `it has the section ${heading} ${count} times: keep one`;
    if (count === 1 && section(body, heading) === null) return `its ${heading} is in a code block`;
  }
  return null;
}

/** What is wrong with a draft's text, or null. */
function wrongIn(draft: Draft, base: Base | null): string | null {
  const known = draftProblem(draft, "the draft", base !== null) ?? unclear(draft.body);
  if (known) return known;
  if (/#T\d/.test(draft.body)) return "it names a draft (#T), but it is the only one";
  if (base && draft.title === base.title && draft.body.trim() === base.body.trim())
    return "it reads as the ticket does now";
  return null;
}

/** What Alfred answered, checked. */
export function readWritten(answer: unknown, terms: DraftTerms): Written {
  const errors = schemaErrors(DRAFT_SCHEMA, answer, "answer");
  if (errors.length) return { wrong: errors.slice(0, 3).join("; ") };
  const { what: said, same_as, draft: raw } = answer as Raw;
  if (same_as !== null) {
    const same = terms.others.get(same_as);
    return same === undefined ? { wrong: `"same_as" names nothing in the list` } : { same };
  }
  const what = safe(said, WHAT, terms, true);
  if (!what) return { wrong: '"what" is empty' };
  const secret = findSecret(what);
  if (secret) return { wrong: `"what" holds what looks like ${secret}: leave it out` };
  if (!raw) return { nothing: what };
  const draft = {
    ...(raw.type && { type: raw.type }),
    title: unquoted(safe(raw.title, CAPS.title, terms)),
    body: safe(raw.body, CAPS.body, terms, true),
  };
  const wrong = wrongIn(draft, terms.base);
  return wrong ? { wrong } : { draft, what };
}

/** The labels an issue has once it has the draft. */
function labels(draft: Draft, base: Base | null): Labels {
  if (base) return labelsAfter(draft, base);
  const said = (name: string) => labelOf(draft.body, name);
  const { type = said(PREFIXES.type) } = draft;
  return { type, risk: said("Risk"), size: said("Size"), complexity: said("Complexity") };
}

/** The existing tests a yes to the text okays changing, as iStack reads them, and why each does. */
function testsIn(body: string): string[] {
  const { tests = [] } = shownTests(body);
  return tests?.map(({ path, why }) => `\`${path}\`: ${why}`) ?? ["a line iStack can't read"];
}

/** What can't be undone, by the ticket's own words, without the label they may stand between. */
const oneWay = (body: string) =>
  saysOneWay(body).map((line) =>
    line
      .replace(/(?<=\S)\s+changes tests:.*$/i, "")
      .replace(/^\W*door\W+(?=\w)/i, "")
      .replace(/^one.?way\W+(?=\w)/i, ""),
  );

function waits(body: string, repo: string): string {
  const { numbers, unread } = ticketsNamed(body, repo);
  if (unread !== null) return `something iStack can't read ("${unread}")`;
  return numbers.map((one) => `#${one}`).join(", ") || "nothing";
}

/** What a line of the facts was, when the draft changes it. */
const was = (now: string, before: string | null) =>
  before === null || before === now ? now : `${now} (it was ${before})`;

/** A line for what the text says in lines of its own, or that it no longer does. */
function stated(label: string, now: string[], before: string[]): string[] {
  if (now.length)
    return [`${label}: ${was(now.join("; "), before.length ? before.join("; ") : null)}`];
  return before.length ? [`${label}: nothing any more (it was ${before.join("; ")})`] : [];
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/;
const ABOVE = "what is above its first heading";

/** The fence of the code block that is open after `line`, given the one open before it; "" for none. */
function fenceAfter(line: string, open: string): string {
  const mark = FENCE.exec(line)?.[1] ?? "";
  if (!open) return mark;
  return mark.startsWith(open) && line.trim() === mark ? "" : open;
}

/**
 * Every line of a text, by the heading of any level it stands under: code, comments and all, so nothing
 * of it can change without its heading being named. A `#` in a code block is no heading.
 */
function parts(body: string): Map<string, string> {
  const all = new Map<string, string>();
  let [under, fence] = [ABOVE, ""];
  for (const line of body.replace(/\r\n?/g, "\n").trim().split("\n")) {
    fence = fenceAfter(line, fence);
    under = (!fence && HEADING.exec(line)?.[1]) || under;
    all.set(under, `${all.get(under) ?? ""}${line.trimEnd()}\n`);
  }
  return new Map([...all].map(([name, text]) => [name, text.trim()]));
}

/** What of the ticket the draft changes, by its headings. */
function changed(draft: Draft, base: Base): string {
  const [now, before] = [parts(draft.body), parts(base.body)];
  const names = [...new Set([...before.keys(), ...now.keys()])];
  const other = names.filter((name) => (now.get(name) ?? "") !== (before.get(name) ?? ""));
  const all = [...(draft.title === base.title ? [] : ["its title"]), ...other];
  return `Changes: ${all.join(", ") || "the order of its parts"}`;
}

/** What only tickets from before 2026-12-24 are labelled with. */
const OLD: (keyof Labels)[] = ["size", "complexity"];

/** What decides how the ticket is run, as the engine reads it: a line each, what changes with what it was. */
export function facts({ draft, base, repo }: Pick<Problem, "draft" | "base" | "repo">): string[] {
  if (!draft) return [];
  const [now, before] = [labels(draft, base), base?.labels];
  const label = Object.entries(PREFIXES).flatMap(([key, name]) => {
    const one = key as keyof Labels;
    if (OLD.includes(one) && !now[one] && !before?.[one]) return [];
    return [`${name}: ${was(now[one] ?? "none", before ? (before[one] ?? "none") : null)}`];
  });
  const body = base?.body ?? "";
  return [
    ...(base ? [changed(draft, base)] : []),
    ...label,
    `Waits for: ${was(waits(draft.body, repo), base ? waits(body, repo) : null)}`,
    ...stated("Can't be undone", oneWay(draft.body), oneWay(body)),
    ...stated("Changes existing tests", testsIn(draft.body), testsIn(body)),
  ];
}

/** Stands for exactly this draft, made from exactly that ticket. */
export function versionOf({
  id,
  draft,
  base,
}: Pick<Problem, "id" | "draft" | "base">): string | null {
  if (!draft) return null;
  const whole = JSON.stringify([id, draft.title, draft.type ?? null, draft.body, base]);
  return createHash("sha256").update(whole).digest("hex").slice(0, 16);
}
