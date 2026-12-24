// What crosses between the engine and a cloud run's job (cloud-job.ts): the request that goes
// in and the result that comes back sealed (cloud-seal.ts). Both sides read what they get here,
// strictly: the job is given its request by whoever starts it, and the engine trusts nothing an
// agent on another machine wrote.

import type { Attempt } from "../api.ts";
import { readPublicKey } from "./cloud-seal.ts";
import { PR_LIMITS, PUSH_LIMITS } from "./isolation.ts";

/** What a run is asked: the workflow's inputs. */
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
  /** A git pack of what `tip` adds to `base`, in base64; empty when nothing. */
  pack: string;
  /** The PR it asked for, as it wrote them; `body` is null when it asked for none. */
  title: string | null;
  body: string | null;
  /** Everything the agent printed. */
  conversation: string;
  /** What the agent says it cost. Only its word, and it can say 0: never for counting money. */
  agentSaysUsd: number | null;
}

/** A result as the engine takes it, with what the run counts for. */
export interface OpenedResult extends CloudResult {
  /**
   * What counts against the day's and the ticket's money: the run's whole limit, until it is
   * priced from what the job's proxy saw (docs/plans/istack-plus-pstack-build.md, 2.3).
   */
  costUsd: number;
}

/** The most of the agent's output a result carries: its last bytes. */
export const CONVERSATION_BYTES = 8 * 1024 * 1024;
/** The most a sealed file may weigh. The job cuts the conversation until its file fits. */
export const RESULT_BYTES = 60 * 1024 * 1024;
/** GitHub's limit on a dispatch's inputs, in characters (docs.github.com, workflow_dispatch). */
export const INPUT_CHARS = 65_535;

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
  brief: text(INPUT_CHARS * 4),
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
 * The request in the event that started the job (the file GITHUB_EVENT_PATH names): a dispatch's
 * inputs, or a PR's description. Null when a PR event asks for none.
 */
export function requestIn(event: {
  inputs?: unknown;
  pull_request?: { body?: string | null };
}): CloudRequest | null {
  if (!event.pull_request) return checkRequest(event.inputs);
  const found = IN_BODY.exec(event.pull_request.body ?? "")?.[1];
  return found ? checkRequest(JSON.parse(Buffer.from(found, "base64").toString("utf8"))) : null;
}
