// The review verdict the done check reads: the reviewer's `ReviewResult` (docs/plans/reviewer-v1.md,
// section 1), checked against the plan's schema. Anything that doesn't fit is an error, never ship.
// TEMPORARY DUPLICATE: the reviewer's own `engine/src/review/result.ts` is being built in
// parallel; once both land, this file keeps only what the done check needs and imports the rest.

export const VERDICTS = ["ship", "fix", "block", "error"] as const;
export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export const CRITERION_STATUSES = ["met", "unmet", "unproven", "not-judged"] as const;

export interface Finding {
  /** A path at the judged head; null for a finding about no one file. */
  file: string | null;
  line: number | null;
  severity: (typeof SEVERITIES)[number];
  title: string;
  body: string;
  criterion?: string;
  category: string;
  /** Set by the engine: false when `file:line` isn't one of the diff's changed lines. */
  inDiff?: boolean;
}

export interface CriterionResult {
  /** `C1`, `C2`, … in the order of the ticket's "Done criteria". */
  id: string;
  status: (typeof CRITERION_STATUSES)[number];
  /** The proof it rests on: a CI step, a test file and name, a screenshot. */
  proof: string;
  why: string;
}

export interface ReviewResult {
  verdict: (typeof VERDICTS)[number];
  findings: Finding[];
  criteria: CriterionResult[];
  summary: string;
  /** The commit judged. */
  reviewedHead: string;
  adapter: string;
  model: string | null;
  costUsd: number | null;
  minutes: number | null;
}

const SHA = /^[0-9a-f]{40}$/;
const CRITERION = /^C[1-9][0-9]{0,2}$/;
/** A repo path: segments not empty, `.` or `..`, no control characters (result.ts's pattern). */
const SEGMENT = String.raw`(?:[^/.\p{Cc}][^/\p{Cc}]*|\.[^/.\p{Cc}][^/\p{Cc}]*|\.\.[^/\p{Cc}]+)`;
const PATH = new RegExp(`^${SEGMENT}(?:/${SEGMENT})*$`, "u");

type Check = (value: unknown) => boolean;

const isString: Check = (value) => typeof value === "string";
const isNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);
const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const oneOf =
  (values: readonly string[]): Check =>
  (value) =>
    values.includes(value as string);
const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === "string" && pattern.test(value);
const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || check(value);

const FINDING: Record<string, Check> = {
  file: orNull(matches(PATH)),
  line: orNull((value) => Number.isSafeInteger(value) && (value as number) >= 1),
  severity: oneOf(SEVERITIES),
  title: isString,
  body: isString,
  criterion: optional(matches(CRITERION)),
  category: matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  inDiff: optional((value) => typeof value === "boolean"),
};
const CRITERION_FIELDS: Record<string, Check> = {
  id: matches(CRITERION),
  status: oneOf(CRITERION_STATUSES),
  proof: isString,
  why: isString,
};
const RESULT: Record<string, Check> = {
  verdict: oneOf(VERDICTS),
  summary: isString,
  reviewedHead: matches(SHA),
  adapter: matches(/^[a-z0-9-]{1,40}$/),
  model: orNull(isString),
  costUsd: orNull(isNumber),
  minutes: orNull(isNumber),
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The first field of `value` that fails its check, named under `where`, or null. */
function badField(value: unknown, fields: Record<string, Check>, where: string): string | null {
  if (!isObject(value)) return `${where} is not an object`;
  const bad = Object.keys(fields).find((name) => !fields[name]?.(value[name]));
  return bad ? `${where}.${bad} is missing or malformed` : null;
}

function badList(value: unknown, fields: Record<string, Check>, where: string): string | null {
  if (!Array.isArray(value)) return `${where} is not a list`;
  for (const [i, item] of value.entries()) {
    const bad = badField(item, fields, `${where}[${i}]`);
    if (bad) return bad;
  }
  return null;
}

/** The verdict, or why it doesn't fit the schema. */
export function parseVerdict(value: unknown): ReviewResult | string {
  const bad =
    badField(value, RESULT, "verdict") ??
    badList((value as Record<string, unknown>).findings, FINDING, "findings") ??
    badList((value as Record<string, unknown>).criteria, CRITERION_FIELDS, "criteria");
  return bad ?? (value as ReviewResult);
}
