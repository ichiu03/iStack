// The review verdict the done check reads: the reviewer's `ReviewResult` (docs/plans/reviewer-v1.md,
// section 1), checked against the plan's schema. Anything that doesn't fit is an error, never ship.
// TEMPORARY DUPLICATE: the reviewer's own `engine/src/review/result.ts` is being built in
// parallel; once both land, this file keeps only what the done check needs and imports the rest.

export const VERDICTS = ["ship", "fix", "block", "error"] as const;
export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export const CRITERION_REVIEWS = ["met", "unmet", "unproven", "not-judged"] as const;

export interface Finding {
  file: string;
  line: number;
  severity: (typeof SEVERITIES)[number];
  title: string;
  body: string;
  criterion?: string;
  category: string;
}

export interface CriterionReview {
  /** The ticket's criterion, `C1`, `C2`, … (the field name is an assumption until result.ts lands). */
  criterion: string;
  status: (typeof CRITERION_REVIEWS)[number];
  /** The proof it rests on: a CI step, a test file and name, a screenshot. */
  proof: string;
  why: string;
}

export interface ReviewResult {
  verdict: (typeof VERDICTS)[number];
  findings: Finding[];
  criteria: CriterionReview[];
  summary: string;
  /** The commit judged. */
  reviewedHead: string;
  adapter: string;
  model: string;
  costUsd: number;
  minutes: number;
}

const SHA = /^[0-9a-f]{40}$/;
const CRITERION = /^C[1-9][0-9]*$/;

type Check = (value: unknown) => boolean;

const isString: Check = (value) => typeof value === "string";
const isNumber: Check = (value) => typeof value === "number" && Number.isFinite(value);
const oneOf =
  (values: readonly string[]): Check =>
  (value) =>
    values.includes(value as string);
const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === "string" && pattern.test(value);

const FINDING: Record<string, Check> = {
  file: isString,
  line: isNumber,
  severity: oneOf(SEVERITIES),
  title: isString,
  body: isString,
  category: isString,
};
const CRITERION_FIELDS: Record<string, Check> = {
  criterion: matches(CRITERION),
  status: oneOf(CRITERION_REVIEWS),
  proof: isString,
  why: isString,
};
const RESULT: Record<string, Check> = {
  verdict: oneOf(VERDICTS),
  summary: isString,
  reviewedHead: matches(SHA),
  adapter: isString,
  model: isString,
  costUsd: isNumber,
  minutes: isNumber,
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
