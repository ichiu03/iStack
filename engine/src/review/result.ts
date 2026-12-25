// What a review comes back as (`ReviewResult`, docs/plans/reviewer-v1.md, "Output"): its types,
// its JSON Schema, and the one validator the engine runs on every result. The adapter's model
// answers in a narrower schema (REVIEWER_OUTPUT_SCHEMA: no engine fields); the engine fills those
// in. No dependencies, so the done check can share it.

export const VERDICTS = ["ship", "fix", "block", "error"] as const;
/** `ship` ready for the user; `fix` the worker can fix it; `block` needs the user; `error` the review didn't complete. */
export type Verdict = (typeof VERDICTS)[number];

export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CRITERION_STATUSES = ["met", "unmet", "unproven", "not-judged"] as const;
export type CriterionStatus = (typeof CRITERION_STATUSES)[number];

export interface Finding {
  /** A path in the repo at the judged head; null for a finding about no one file (a CI job). */
  file: string | null;
  /** A line of `file` at the judged head; null for none. */
  line: number | null;
  severity: Severity;
  title: string;
  body: string;
  /** The done criterion it bears on, `C1`, `C2`, ... */
  criterion?: string;
  /** A short slug (`duplicate-helper`) that the repeat-mistake loop counts. */
  category: string;
  /** Set by the engine: false when `file:line` isn't one of the diff's changed lines (kept, marked "not in the diff"). */
  inDiff?: boolean;
}

export interface CriterionResult {
  /** `C1`, `C2`, ... in the order of the ticket's "Done criteria". */
  id: string;
  status: CriterionStatus;
  /** What it rests on: a CI step, a test file and name, a screenshot. Empty when nothing. */
  proof: string;
  /** One line of why. */
  why: string;
}

export const SAFETY_STATUSES = ["proven", "unproven"] as const;

/** The one fact a change is safe because of (blast-radius, `work-skills.ts`), and whether it holds. */
export interface SafetyFact {
  status: (typeof SAFETY_STATUSES)[number];
  fact: string;
  /** What shows it, by file and line, or the case that couldn't be ruled out and what would prove it. */
  why: string;
}

/** What the agent that ran the change did, as the engine counted it. */
export interface RanChange {
  /** The commands it ran. */
  commands: number;
  /** Its findings left out for want of a command it ran and what that printed. */
  dropped: number;
}

/** What each fresh agent of a group looks for besides what every one does (group.ts). */
const ANGLES = ["ticket", "break", "around", "fix"] as const;
export type AngleId = (typeof ANGLES)[number];

/** What one of a group came to; `none` is one that gave no answer, though it was asked twice. */
const CAME_TO = ["pass", "notes", "fail", "unproven", "none"] as const;

export interface Checker {
  angle: AngleId;
  said: (typeof CAME_TO)[number];
  /** The problem it found, what it couldn't prove, or why there is no answer; "" for a pass. */
  why: string;
}

/** The fresh agents whose answers one result puts together (group.ts). */
export interface GroupResult {
  /** Why the ticket gets several. */
  why: string;
  checkers: Checker[];
  /** For the one that looked again after a small fix: the commit the whole group had judged. */
  after?: string;
  /** For the whole group: every file the pull request changed then, by each name it had. */
  files?: string[];
  /** The hash of the ticket's text they judged it by. */
  ticket?: string;
}

export interface ReviewResult {
  verdict: Verdict;
  findings: Finding[];
  criteria: CriterionResult[];
  /** Left out when it wasn't checked, as at low risk. */
  safety?: SafetyFact;
  /** Set when an agent ran the change (fresh-agent.ts); absent when one only read it. */
  ran?: RanChange;
  /** Set when a group judged it. */
  group?: GroupResult;
  /** Three lines at most. */
  summary: string;
  /** The commit judged. */
  reviewedHead: string;
  /**
   * Which adapter ran (`claude`, `fake`); or `ci` when CI's failures stood in for a review, and CLASH
   * when a clash with the branch the PR goes into did, and OUTSIDE when the outside reviewer's own review did.
   */
  adapter: string;
  model: string | null;
  costUsd: number | null;
  minutes: number | null;
}

/** The adapter of a `fix` nobody reviewed for: the PR clashes with what has merged since. */
export const CLASH = "clash";

/** The adapter of a `fix` that the outside reviewer asked for on GitHub (outside.ts). */
export const OUTSIDE = "outside";

type SchemaType = "object" | "array" | "string" | "integer" | "number" | "boolean";

/** The subset of JSON Schema these schemas use, and all the validator understands. */
export interface Schema {
  type?: SchemaType | [SchemaType, "null"];
  enum?: readonly string[];
  pattern?: string;
  maxLength?: number;
  minimum?: number;
  maxItems?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: readonly string[];
  additionalProperties?: false;
}

/** A path segment: not empty, `.` or `..`, no slash or control character. No lookarounds, for any validator. */
const SEGMENT =
  "(?:[^/.\\u0000-\\u001f][^/\\u0000-\\u001f]*|\\.[^/.\\u0000-\\u001f][^/\\u0000-\\u001f]*|\\.\\.[^/\\u0000-\\u001f]+)";

export const text = (maxLength: number): Schema => ({ type: "string", maxLength });

export const LIMITS = { findings: 50, criteria: 50, title: 200, body: 4000, summary: 600 };

export const FINDING: Schema = {
  type: "object",
  properties: {
    file: {
      type: ["string", "null"],
      maxLength: 300,
      pattern: `^${SEGMENT}(/${SEGMENT})*$`,
    },
    line: { type: ["integer", "null"], minimum: 1 },
    severity: { type: "string", enum: SEVERITIES },
    title: text(LIMITS.title),
    body: text(LIMITS.body),
    criterion: { type: "string", pattern: "^C[1-9][0-9]{0,2}$" },
    category: { type: "string", maxLength: 40, pattern: "^[a-z0-9]+(-[a-z0-9]+)*$" },
    inDiff: { type: "boolean" },
  },
  required: ["file", "line", "severity", "title", "body", "category"],
  additionalProperties: false,
};

const CRITERION: Schema = {
  type: "object",
  properties: {
    id: { type: "string", pattern: "^C[1-9][0-9]{0,2}$" },
    status: { type: "string", enum: CRITERION_STATUSES },
    proof: text(500),
    why: text(500),
  },
  required: ["id", "status", "proof", "why"],
  additionalProperties: false,
};

const SAFETY: Schema = {
  type: "object",
  properties: {
    status: { type: "string", enum: SAFETY_STATUSES },
    fact: text(500),
    why: text(500),
  },
  required: ["status", "fact", "why"],
  additionalProperties: false,
};

const count: Schema = { type: "integer", minimum: 0 };
const RAN: Schema = {
  type: "object",
  properties: { commands: count, dropped: count },
  required: ["commands", "dropped"],
  additionalProperties: false,
};

const CHECKER: Schema = {
  type: "object",
  properties: {
    angle: { type: "string", enum: ANGLES },
    said: { type: "string", enum: CAME_TO },
    why: text(LIMITS.title),
  },
  required: ["angle", "said", "why"],
  additionalProperties: false,
};

const GROUP: Schema = {
  type: "object",
  properties: {
    why: text(500),
    checkers: { type: "array", maxItems: ANGLES.length, items: CHECKER },
    after: { type: "string", pattern: "^[0-9a-f]{40}$" },
    files: { type: "array", items: { type: "string" } },
    ticket: { type: "string", pattern: "^[0-9a-f]{64}$" },
  },
  required: ["why", "checkers"],
  additionalProperties: false,
};

/** Three lines at most. */
export const SUMMARY: Schema = { ...text(LIMITS.summary), pattern: "^[^\\n]*(\\n[^\\n]*){0,2}$" };

export const REVIEW_RESULT_SCHEMA: Schema = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: VERDICTS },
    findings: { type: "array", maxItems: LIMITS.findings, items: FINDING },
    criteria: { type: "array", maxItems: LIMITS.criteria, items: CRITERION },
    safety: SAFETY,
    ran: RAN,
    group: GROUP,
    summary: SUMMARY,
    reviewedHead: { type: "string", pattern: "^[0-9a-f]{40}$" },
    adapter: { type: "string", pattern: "^[a-z0-9-]{1,40}$" },
    model: { type: ["string", "null"], maxLength: 100 },
    costUsd: { type: ["number", "null"], minimum: 0 },
    minutes: { type: ["number", "null"], minimum: 0 },
  },
  required: [
    ...["verdict", "findings", "criteria", "summary", "reviewedHead"],
    ...["adapter", "model", "costUsd", "minutes"],
  ],
  additionalProperties: false,
};

/** What an adapter's model answers: its own verdict (never `error`), findings, criteria, safety, summary. */
export interface ReviewerOutput {
  verdict: Exclude<Verdict, "error">;
  findings: Omit<Finding, "inDiff">[];
  criteria: CriterionResult[];
  safety?: SafetyFact;
  summary: string;
}

const { inDiff: _engineOnly, ...modelFinding } = FINDING.properties ?? {};

export const REVIEWER_OUTPUT_SCHEMA: Schema = {
  type: "object",
  properties: {
    verdict: { type: "string", enum: ["ship", "fix", "block"] },
    findings: {
      type: "array",
      maxItems: LIMITS.findings,
      items: { ...FINDING, properties: modelFinding },
    },
    criteria: { type: "array", maxItems: LIMITS.criteria, items: CRITERION },
    safety: SAFETY,
    summary: SUMMARY,
  },
  required: ["verdict", "findings", "criteria", "summary"],
  additionalProperties: false,
};

const TYPE_NAMES: Record<string, string> = {
  object: "an object",
  array: "a list",
  string: "a string",
  number: "a number",
  integer: "an integer",
  boolean: "a boolean",
};

const typeOf = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

function typeFits(type: string, value: unknown): boolean {
  if (type === "integer") return Number.isInteger(value);
  if (type === "number") return typeof value === "number" && Number.isFinite(value);
  return typeOf(value) === type;
}

function stringErrors(schema: Schema, value: string, at: string): string[] {
  if (schema.maxLength !== undefined && value.length > schema.maxLength)
    return [`${at} is over ${schema.maxLength} characters`];
  if (schema.pattern && !new RegExp(schema.pattern, "u").test(value))
    return [`${at} doesn't match ${schema.pattern}`];
  return [];
}

function scalarErrors(schema: Schema, value: unknown, at: string): string[] {
  if (schema.enum && !schema.enum.includes(value as string))
    return [`${at} isn't one of ${schema.enum.join(", ")}`];
  if (typeof value === "string") return stringErrors(schema, value, at);
  if (typeof value === "number" && schema.minimum !== undefined && value < schema.minimum)
    return [`${at} is below ${schema.minimum}`];
  return [];
}

function objectErrors(schema: Schema, value: Record<string, unknown>, at: string): string[] {
  const properties = schema.properties ?? {};
  const missing = (schema.required ?? []).filter((key) => !Object.hasOwn(value, key));
  const extra = Object.keys(value).filter((key) => !Object.hasOwn(properties, key));
  return [
    ...missing.map((key) => `${at}.${key} is missing`),
    ...extra.map((key) => `${at}.${key} isn't allowed`),
    ...Object.entries(properties).flatMap(([key, inner]) =>
      Object.hasOwn(value, key) ? schemaErrors(inner, value[key], `${at}.${key}`) : [],
    ),
  ];
}

/** Every way `value` breaks `schema`, as "<path> <why>"; empty when it fits. */
export function schemaErrors(schema: Schema, value: unknown, at = "result"): string[] {
  const types = [schema.type ?? []].flat();
  if (types.length && !types.some((type) => typeFits(type, value)))
    return [`${at} is not ${types.map((type) => TYPE_NAMES[type] ?? type).join(" or ")}`];
  if (Array.isArray(value)) {
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      return [`${at} has over ${schema.maxItems} items`];
    return value.flatMap((item, i) =>
      schema.items ? schemaErrors(schema.items, item, `${at}[${i}]`) : [],
    );
  }
  if (typeOf(value) === "object") return objectErrors(schema, value as Record<string, unknown>, at);
  return scalarErrors(schema, value, at);
}

/** Every way `value` fails to be a ReviewResult; empty when it is one. */
export const reviewResultErrors = (value: unknown) => schemaErrors(REVIEW_RESULT_SCHEMA, value);

/** Every way an adapter's answer fails REVIEWER_OUTPUT_SCHEMA; empty when it fits. */
export const reviewerOutputErrors = (value: unknown) =>
  schemaErrors(REVIEWER_OUTPUT_SCHEMA, value, "output");
