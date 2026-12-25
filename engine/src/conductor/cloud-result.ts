// What crosses between the engine and a cloud run's job (cloud-job.ts): the request that goes
// in and the result that comes back sealed (cloud-seal.ts). Both sides read what they get here,
// strictly: the job is given its request by whoever starts it, and the engine trusts nothing an
// agent on another machine wrote.

import { join } from "node:path";
import type { Attempt } from "../api.ts";
import { readPublicKey } from "./cloud-seal.ts";
import { DECISIONS_LIMIT } from "./decision-log.ts";
import { isShownPath, SHOWN_LIMITS } from "./evidence.ts";
import { PR_LIMITS, PUSH_LIMITS } from "./isolation.ts";
import { PIECE_LIMITS } from "./piece-take.ts";

/**
 * What GitHub is given of a run, the workflow's inputs: ids, keys and nothing anyone could read. A run's
 * inputs aren't secret: with debug logging GitHub puts them in a log anyone signed in may download.
 */
export interface CloudInputs {
  /** The engine's own id for the run (a UUID), which its result must carry. */
  request_id: string;
  /** The public key its result is sealed to (newKeys). */
  public_key: string;
  /** The blob on GitHub that holds the rest, encrypted (cloud-parcel.ts). */
  parcel: string;
  /** That blob's key, sealed to the job's own (CLOUD_JOB_KEY). */
  parcel_key: string;
}

/** What a run is asked. It goes to the job in the parcel. */
export interface CloudRequest {
  /** The engine's own id for it (a UUID), which the result must carry. */
  request_id: string;
  /** The public key its result is sealed to (newKeys). */
  public_key: string;
  /** The commit the work starts from, and the branch it is done on. */
  base: string;
  branch: string;
  /** The model and effort the agent runs with, and its spending limit in dollars. */
  model: string;
  effort: Attempt["effort"];
  usd: string;
  /** The agent's brief. Never printed by the job. */
  brief: string;
  /** How long the agent may work, in minutes, from when it starts: the job stops it there. */
  minutes?: string;
  /** "yes" for a run that may change nothing: a last look, or one that only plans (claude-worker.ts). */
  look?: string;
  /** For work that settles a clash: the default branch's commit to merge in, which the job begins. */
  merge?: string;
}

/** What a run showed (evidence.ts), as it crosses: each file by its path in the evidence folder, in base64. */
export interface CloudEvidence {
  files: Record<string, string>;
  /** What of it isn't here, in the job's words. */
  note: string | null;
}

/** What a run hands back. */
export interface CloudResult {
  /** Whether the agent ended by itself; false is work saved from a run stopped midway. */
  finished: boolean;
  /** The agent's exit code, once it ended. */
  exit: number | null;
  /** Why some of it is missing, in the job's words. */
  problem: string | null;
  base: string;
  branch: string;
  /** The branch's commit; `base` when the agent committed nothing. */
  tip: string;
  /** A git pack of what `tip` adds to `base`, and to `merge`, in base64; empty when nothing. */
  pack: string;
  /** The PR it asked for, as it wrote them; `body` is null when it asked for none. */
  title: string | null;
  body: string | null;
  /** Everything the agent printed. */
  conversation: string;
  /** What the agent says it cost. Only its word, and it can say 0: never for counting money. */
  agentSaysUsd: number | null;
  /** The job stopped the agent at its time limit. */
  outOfTime?: boolean;
  /** The commit, on `tip`, of what the agent left uncommitted, in `pack` too; `tip` when nothing. */
  rest?: string;
  /** Why what it left uncommitted isn't all there, in the job's words. */
  restProblem?: string | null;
  /** What it said besides its PR (saidFiles), what a last look found (lookFile), and a plan (planFile). */
  ticketProblem?: string | null;
  drafts?: string | null;
  taste?: string | null;
  questions?: string | null;
  disputed?: string | null;
  /** The small pull requests it handed in (piecesDir), each file's text by its number. */
  pieces?: Record<string, string> | null;
  /** Those of them that were the same at the save before, so the agent isn't writing them any more. */
  steady?: number[] | null;
  /** Which of the run's saves this is, from 1 on: the higher, the newer. A job from before it had one sends none. */
  save?: number | null;
  trivial?: string | null;
  /** The edit it drafted of the skill that proves a change (skillEditFile). */
  skill?: string | null;
  looked?: string | null;
  plan?: string | null;
  /** Its decision log (decisionsFile). */
  decisions?: string | null;
  /** What it showed; the job leaves it out when the rest of the result has no room for it. */
  evidence?: CloudEvidence | null;
  /** Claude Code's own file of the conversation, to go on from (conversations.ts): gzip, in base64. */
  transcript?: string | null;
  /** It went on with the conversation it was sent. */
  resumed?: boolean;
}

/** A result as the engine takes it, with what the run counts for. */
export interface OpenedResult extends CloudResult {
  /**
   * What counts against the day's and the ticket's money: the run's whole limit, until it is
   * priced from what the job's proxy saw (docs/plans/istack-plus-pstack-build.md, 2.3).
   */
  costUsd: number;
}

/**
 * What the job hands back instead of a result when it started no agent, for want of what only the user can
 * put right: its key isn't the one the parcel's is sealed to (`key`), it can't make out what is in it
 * (`words`), or it has no Claude login that could be one (`login`).
 */
const UNOPENED = {
  key: "the key on GitHub isn't this Mac's: run pnpm cloud-key again",
  words:
    "the job on GitHub couldn't make out what it was sent: it and this iStack aren't of one version",
  login:
    "the Claude login on GitHub is missing or isn't one line: save it again as CLAUDE_CODE_OAUTH_TOKEN in istack-agents",
};
export const unopened = (what: keyof typeof UNOPENED) => JSON.stringify({ unopened: what });

/** Why no agent was started, in plain words, when that is what a decrypted file says; else undefined. */
export const whyUnopened = (json: string): string | undefined =>
  Object.entries(UNOPENED).find(([what]) => json === unopened(what as keyof typeof UNOPENED))?.[1];

/** The most the conversation's own file may weigh in a result, zipped: a longer one stays behind. */
export const TRANSCRIPT_BYTES = 8 * 1024 * 1024;
/** The most what a run showed may weigh in a result, in base64: evidence.ts keeps no more of it. */
export const EVIDENCE_BYTES = Math.ceil(SHOWN_LIMITS.bytes / 3) * 4;
/** The most of the agent's output a result carries: its last bytes. */
export const CONVERSATION_BYTES = 8 * 1024 * 1024;
/** The most a sealed file may weigh. The job cuts the conversation until its file fits. */
export const RESULT_BYTES = 60 * 1024 * 1024;
/** The most a brief may weigh. */
const BRIEF_BYTES = 1024 * 1024;

/** The agent's home on GitHub's machine (CLOUD_JOB_HOME in cloud-run.yml), which its brief speaks of. */
export const AGENT_HOME = "/home/agent";
/** Where in its home the agent works: its clone, and the "log" its outbox and temp are beside. */
export const agentPlaces = (home: string) => ({
  dir: join(home, "repo"),
  log: join(home, "run.log"),
});

const COMMIT = /^[0-9a-f]{40}$/;
const BRANCH = /^(?!.*(?:\.\.|\/\/|\.lock(?:\/|$)))[A-Za-z0-9][\w./-]{0,199}(?<![./])$/;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export type Check = (value: unknown) => boolean;
const matches =
  (pattern: RegExp): Check =>
  (value) =>
    typeof value === "string" && pattern.test(value);
const text =
  (most: number): Check =>
  (value) =>
    typeof value === "string" && Buffer.byteLength(value) <= most;
export const orNull =
  (check: Check): Check =>
  (value) =>
    value === null || check(value);
const base64 =
  (most: number): Check =>
  (value) => {
    if (typeof value !== "string") return false;
    const bytes = Buffer.from(value, "base64");
    return bytes.length <= most && bytes.toString("base64") === value;
  };

/** For a field older engines and jobs don't send: GitHub gives an input nobody named as "" or null. */
export const optional =
  (check: Check): Check =>
  (value) =>
    value === undefined || value === null || value === "" || check(value);

const isEvidence: Check = (value) => {
  if (typeof value !== "object" || value === null) return false;
  const { files, note } = value as Partial<CloudEvidence>;
  if (typeof files !== "object" || files === null) return false;
  const all = Object.entries(files);
  const size = all.reduce((sum, [, bytes]) => sum + String(bytes).length, 0);
  return (
    orNull(text(1024))(note ?? null) &&
    size <= EVIDENCE_BYTES &&
    all.every(([path, bytes]) => isShownPath(path) && base64(SHOWN_LIMITS.bytes)(bytes))
  );
};

/** The most of the agent's pieces a result holds: one more than a run may hand in, so that the engine says so. */
export const MOST_PIECES = PIECE_LIMITS.pieces + 1;

const arePieces: Check = (value) => {
  if (typeof value !== "object" || value === null) return false;
  const all = Object.entries(value);
  const isPiece = ([n, one]: [string, unknown]) =>
    /^[1-9]\d?$/.test(n) && text(PR_LIMITS.body)(one);
  return all.length <= MOST_PIECES && all.every(isPiece);
};

const isKey: Check = (value) => {
  try {
    return readPublicKey(String(value)).type === "public";
  } catch {
    return false;
  }
};

const REQUEST: Record<keyof CloudRequest, Check> = {
  request_id: matches(UUID),
  public_key: isKey,
  base: matches(COMMIT),
  branch: matches(BRANCH),
  model: matches(/^[a-z0-9][\w.[\]-]{0,63}$/),
  effort: matches(/^(?:low|medium|high)$/),
  usd: matches(/^\d{1,3}(?:\.\d{1,2})?$/),
  brief: text(BRIEF_BYTES),
  minutes: optional(matches(/^\d{1,4}(?:\.\d{1,3})?$/)),
  look: optional(matches(/^yes$/)),
  merge: optional(matches(COMMIT)),
};

const INPUTS: Record<keyof CloudInputs, Check> = {
  request_id: matches(UUID),
  public_key: isKey,
  parcel: matches(COMMIT),
  parcel_key: matches(/^[A-Za-z0-9+/]{1,2000}={0,2}$/),
};

const RESULT: Record<keyof CloudResult, Check> = {
  finished: (value) => typeof value === "boolean",
  exit: orNull(Number.isInteger),
  problem: orNull(text(1024)),
  base: matches(COMMIT),
  branch: matches(BRANCH),
  tip: matches(COMMIT),
  pack: base64(PUSH_LIMITS.bytes),
  title: orNull(text(PR_LIMITS.title)),
  body: orNull(text(PR_LIMITS.body)),
  conversation: text(CONVERSATION_BYTES),
  agentSaysUsd: orNull((value) => Number.isFinite(value) && (value as number) >= 0),
  outOfTime: optional((value) => typeof value === "boolean"),
  rest: optional(matches(COMMIT)),
  restProblem: optional(text(1024)),
  ticketProblem: optional(text(PR_LIMITS.body)),
  drafts: optional(text(PR_LIMITS.body)),
  taste: optional(text(PR_LIMITS.body)),
  questions: optional(text(PR_LIMITS.body)),
  disputed: optional(text(PR_LIMITS.body)),
  pieces: optional(arePieces),
  steady: optional(
    (value) =>
      Array.isArray(value) &&
      value.length <= MOST_PIECES &&
      value.every((n) => Number.isInteger(n) && n > 0 && n < 100),
  ),
  save: optional((value) => Number.isSafeInteger(value) && (value as number) > 0),
  trivial: optional(text(PR_LIMITS.body)),
  skill: optional(text(PR_LIMITS.body)),
  looked: optional(text(PR_LIMITS.body)),
  plan: optional(text(PR_LIMITS.body)),
  decisions: optional(text(DECISIONS_LIMIT)),
  evidence: optional(isEvidence),
  transcript: optional(base64(TRANSCRIPT_BYTES)),
  resumed: optional((value) => typeof value === "boolean"),
};

/** `value`'s fields named in `checks`, each checked; throws naming the first that fails, never its value. */
export function checked<T>(what: string, value: unknown, checks: Record<keyof T, Check>): T {
  const fields = (typeof value === "object" && value ? value : {}) as Record<string, unknown>;
  const names = Object.keys(checks) as (keyof T & string)[];
  const bad = names.find((name) => !checks[name](fields[name]));
  if (bad) throw new Error(`the ${what} is not well formed: ${bad}`);
  return Object.fromEntries(names.map((name) => [name, fields[name]])) as T;
}

export const checkRequest = (value: unknown) =>
  checked<CloudRequest>("cloud run's request", value, REQUEST);

/** Exactly these, and each of the shape of an id or a key. */
export const checkInputs = (value: unknown) =>
  checked<CloudInputs>("cloud run's inputs", value, INPUTS);

/** The result in a decrypted file, for the work asked for; throws why it is refused. */
export function readResult(
  json: string,
  asked: Pick<CloudRequest, "base" | "branch" | "usd">,
): OpenedResult {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    throw new Error("the run's result is not well formed: it isn't JSON");
  }
  const result = checked<CloudResult>("run's result", value, RESULT);
  for (const name of ["base", "branch"] as const) {
    if (result[name] !== asked[name]) {
      throw new Error(`the result is for other work: its ${name} is ${result[name]}`);
    }
  }
  return { ...result, costUsd: Number(asked.usd) };
}

// Until the workflow is on the default branch only a pull request can start it, so there the
// request rides in the PR's description, as a comment GitHub doesn't show.
const IN_BODY = /<!-- istack-cloud-run ([A-Za-z0-9+/=]+) -->/;

export const requestComment = (request: CloudRequest) =>
  `<!-- istack-cloud-run ${Buffer.from(JSON.stringify(request)).toString("base64")} -->`;

/**
 * What the event that started the job asks for (the file GITHUB_EVENT_PATH names): a dispatch's inputs,
 * or the whole request in a PR's description, a proof's, with nothing to hide. Null when a PR asks for none.
 */
export function requestIn(event: {
  inputs?: unknown;
  pull_request?: { body?: string | null };
}): CloudRequest | CloudInputs | null {
  if (!event.pull_request) {
    const { inputs } = event;
    const sealed = typeof inputs === "object" && inputs !== null && "parcel" in inputs;
    return sealed ? checkInputs(inputs) : checkRequest(inputs);
  }
  const found = IN_BODY.exec(event.pull_request.body ?? "")?.[1];
  return found ? checkRequest(JSON.parse(Buffer.from(found, "base64").toString("utf8"))) : null;
}
