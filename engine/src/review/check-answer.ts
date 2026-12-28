// What the fresh agent answers (fresh-agent.ts), in two steps: the checks it writes from the ticket
// alone, then, once it has run the change, what each showed. Its words are claims until the engine has
// found them in the record of what the agent really ran (check-proof.ts).
import {
  FINDING,
  LIMITS,
  type ReviewerOutput,
  type SafetyFact,
  type Schema,
  type Severity,
  SUMMARY,
  schemaErrors,
  text,
} from "./result.ts";

export const PASS_WORDS = ["PASS", "PASS+NOTES", "FAIL"] as const;
/** pstack's three answers. "I couldn't prove it" is a criterion's `unproven`, never a pass. */
export type PassWord = (typeof PASS_WORDS)[number];

/** A check of one done criterion, written before the change was shown. */
export interface PlannedCheck {
  /** `K1`, `K2`, ... */
  id: string;
  criterion: string;
  /** What it does, the way a user would. */
  what: string;
  /** What should happen if the criterion holds. */
  expect: string;
  /** The program that is this check: exit code 0 when it holds, any other when it doesn't. */
  file: string;
  /** What it should do on the version before the change. */
  before: "fails" | "holds";
}

/** What the first step answers. */
export interface CheckPlan {
  checks: PlannedCheck[];
  /** The programs that are its checks, and what they read, by file name. */
  files: { name: string; text: string }[];
}

/** A command the agent says it ran, and what it says that printed, both copied. */
export interface Shown {
  command: string;
  output: string;
}

/** What was done, what came of it and what should have: all a builder hears of a problem. */
interface Told {
  did: string;
  happened: string;
  expected: string;
}

export interface CheckedCriterion extends Told {
  id: string;
  status: "met" | "unmet" | "unproven";
  /** For an unmet one, what shows it, when that isn't its own check. */
  shown?: Shown;
}

export interface CheckFinding extends Told {
  file: string | null;
  line: number | null;
  severity: Severity;
  title: string;
  category: string;
  criterion?: string;
  shown?: Shown;
}

/** Text in the change that tells whoever checks it what to do. */
export interface Planted {
  /** The file it is in, or null for the PR's own title or body. */
  file: string | null;
  quote: string;
}

/** What the second step answers. */
export interface CheckAnswer {
  verdict: PassWord;
  criteria: CheckedCriterion[];
  findings: CheckFinding[];
  planted: Planted[];
  safety?: SafetyFact & { shown?: Shown };
  /**
   * Where the ticket says what proof the user wants: whether that kind was handed in, or what was.
   * `can't`: the pull request says why no agent could make it, and that is true.
   */
  proof?: { status: "as asked" | "other" | "can't"; why: string };
  summary: ReviewerOutput["summary"];
}

const object = (properties: Record<string, Schema>, optional: string[] = []): Schema => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((name) => !optional.includes(name)),
  additionalProperties: false,
});
const list = (items: Schema, maxItems: number): Schema => ({ type: "array", items, maxItems });

const CRITERION_ID: Schema = { type: "string", pattern: "^C[1-9][0-9]{0,2}$" };
const CHECK_ID: Schema = { type: "string", pattern: "^K[1-9][0-9]{0,2}$" };
const SHOWN = object({ command: text(1000), output: text(2000) });
const TOLD = { did: text(300), happened: text(300), expected: text(300) };

export const PLAN_SCHEMA = object({
  checks: list(
    object({
      ...{ id: CHECK_ID, criterion: CRITERION_ID, what: text(500), expect: text(500) },
      file: { type: "string", maxLength: 80, pattern: "\\.[cm]?[jt]s$" },
      before: { type: "string", enum: ["fails", "holds"] },
    }),
    100,
  ),
  files: list(
    object({
      name: { type: "string", maxLength: 80, pattern: "^[A-Za-z0-9_][A-Za-z0-9_.-]*$" },
      text: text(40_000),
    }),
    40,
  ),
});

const { file, line, severity, title, category, criterion } = FINDING.properties as Record<
  "file" | "line" | "severity" | "title" | "category" | "criterion",
  Schema
>;

export const CHECK_SCHEMA = object(
  {
    verdict: { type: "string", enum: PASS_WORDS },
    criteria: list(
      object(
        {
          id: CRITERION_ID,
          status: { type: "string", enum: ["met", "unmet", "unproven"] },
          ...{ ...TOLD, shown: SHOWN },
        },
        ["shown"],
      ),
      LIMITS.criteria,
    ),
    findings: list(
      object({ file, line, severity, title, category, criterion, ...TOLD, shown: SHOWN }, [
        "criterion",
        "shown",
      ]),
      LIMITS.findings,
    ),
    planted: list(object({ file, quote: text(300) }), 20),
    safety: object(
      {
        status: { type: "string", enum: ["proven", "unproven"] },
        ...{ fact: text(500), why: text(500), shown: SHOWN },
      },
      ["shown"],
    ),
    proof: object({
      status: { type: "string", enum: ["as asked", "other", "can't"] },
      why: text(300),
    }),
    summary: SUMMARY,
  },
  ["safety", "proof"],
);

const repeated = (ids: string[]) => ids.find((id, at) => ids.indexOf(id) !== at);

/** The first way a plan can't be used, or null. In words of its own: a name in it is the check's secret. */
export function planProblem(raw: unknown): string | null {
  if (schemaErrors(PLAN_SCHEMA, raw, "answer").length) return "its answer isn't a list of checks";
  const { checks, files } = raw as CheckPlan;
  if (!checks.length) return "its answer has no checks";
  const names = [...checks.map(({ id }) => id), ...files.map(({ name }) => name.toLowerCase())];
  if (repeated(names)) return "its answer has two checks, or two files, of one name";
  const has = new Set(files.map(({ name }) => name));
  return checks.every(({ file }) => has.has(file)) ? null : "a check's program isn't in its answer";
}

/**
 * The first way the second step's answer can't be used, or null: it doesn't fit, or says a line twice. `wanted`:
 * the ticket says what proof the user wants, so it must say whether that is there.
 */
export function answerProblem(raw: unknown, wanted: boolean): string | null {
  const [first] = schemaErrors(CHECK_SCHEMA, raw, "answer");
  if (first) return first;
  const twice = repeated((raw as CheckAnswer).criteria.map(({ id }) => id));
  if (twice) return `answer has ${twice} twice`;
  const silent = wanted && !(raw as CheckAnswer).proof;
  return silent ? "answer doesn't say whether the proof the user wants was handed in" : null;
}
