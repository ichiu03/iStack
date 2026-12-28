// The engine's side of a run on a GitHub Actions machine (.github/workflows/cloud-run.yml): starts
// it, finds it, reads its state, stops it, fetches what it sealed, and puts its commits where a
// local run's would be, in the private clone the engine made for the attempt (isolatedClone). From
// there they go the way every worker's work goes: snapshot (harvest), secret scan (checkIncoming),
// push by the engine (pushIncoming). The job can't push, and nothing it returns is trusted.
// cloud-adapter.ts is the worker that uses it.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Attempt } from "../api.ts";
import type { Gh } from "../gh.ts";
import { OF_PR, refuseNames } from "../private-names.ts";
import { isSavedName, resultName } from "./cloud-names.ts";
import { checkPack } from "./cloud-pack.ts";
import {
  type Check,
  type CloudInputs,
  type CloudRequest,
  type CloudResult,
  checked,
  checkInputs,
  type OpenedResult,
  optional,
  orNull,
  RESULT_BYTES,
  readResult,
  whyUnopened,
} from "./cloud-result.ts";
import { open } from "./cloud-seal.ts";
import { withoutMentions } from "./commit-words.ts";
import { ghProblem } from "./gh-problem.ts";
import {
  type Clone,
  checkIncoming,
  git,
  hardened,
  harvest,
  pushIncoming,
  SAFE,
  serial,
} from "./isolation.ts";
import { findSecret } from "./secrets.ts";
import { NoCloud } from "./worker.ts";

const WORKFLOW = "cloud-run.yml";

/** Waits, or until `signal` aborts. */
export const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  sleep(ms, undefined, { signal }).catch(() => {});

/** A run's title on GitHub (the workflow's `run-name`), which says whose it is. */
export const runTitle = (requestId: string) => `Cloud run ${requestId}`;

/**
 * Something GitHub didn't do, in plain words. `sure`: it turned it down, so nothing happened. `gone`: it
 * has no such thing, or none it shows this login.
 */
export class GithubError extends Error {
  readonly sure: boolean;
  readonly gone: boolean;
  constructor(why: string, sure: boolean, gone = false) {
    super(why);
    this.sure = sure;
    this.gone = gone;
  }
}

/** It isn't known whether GitHub started a run: look again (findRun) before asking for another. */
export class StartUnknown extends Error {
  /** GitHub clearly turned this ask down, though it may have taken one before. */
  refused = false;
}

/** GitHub turned the only start it was asked for down, so there is no run and won't be one. */
export class StartRefused extends Error {}

/** What GitHub handed over isn't work the engine takes: the run's own failure, and no use asking again. */
export class WorkRefused extends Error {}

/** What GitHub says of something it doesn't have, and of inputs it won't take. */
const TURNED_DOWN: [RegExp, string][] = [
  [/HTTP 404/, "it has no such workflow or run, or none this login may use"],
  [/HTTP 422/, "it doesn't take what was asked"],
];

/**
 * gh's answer. A failure is put in our own words (ghProblem): gh's message is its whole command
 * line, which can also read like a reason.
 */
export async function ask(gh: Gh, ...args: string[]): Promise<string> {
  return gh(["api", ...args]).catch((error: Error & { stderr?: string }) => {
    const command = !error.stderr && /^Command failed/.test(error.message);
    const down = TURNED_DOWN.find(([pattern]) => pattern.test(error.stderr ?? ""));
    if (down) throw new GithubError(down[1], true, down === TURNED_DOWN[0]);
    const { why, sure } = ghProblem(command ? Object.assign(error, { message: "" }) : error);
    throw new GithubError(why, sure);
  });
}

/** gh's JSON answer, the fields named in `checks` only, each checked. */
async function askFor<T>(gh: Gh, checks: Record<keyof T, Check>, ...args: string[]): Promise<T> {
  const answer = await ask(gh, ...args);
  let value: unknown;
  try {
    value = JSON.parse(answer);
  } catch {
    throw new GithubError("GitHub's answer isn't one this understands: it isn't JSON", false);
  }
  return checked<T>("answer from GitHub", value, checks);
}

const isId: Check = (value) => Number.isSafeInteger(value) && (value as number) > 0;
const isText: Check = (value) => typeof value === "string";
const isList: Check = Array.isArray;

/**
 * Asks GitHub for a run by dispatch, which works once the workflow is on the default branch; `ref`
 * is the branch whose workflow and job script run, so always the default one. Answers the run's id
 * when GitHub gives it. https://docs.github.com/en/rest/actions/workflows
 */
async function dispatch(gh: Gh, repo: string, ref: string, request: CloudInputs) {
  const inputs = Object.entries(checkInputs(request)).flatMap(([name, value]) => [
    "-f",
    `inputs[${name}]=${value}`,
  ]);
  const path = `repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`;
  const how = ["-X", "POST", "-f", `ref=${ref}`, "-F", "return_run_details=true"];
  const checks = { workflow_run_id: isId };
  const answer = await askFor<{ workflow_run_id: number }>(gh, checks, path, ...how, ...inputs);
  return answer.workflow_run_id;
}

/**
 * The runs started for `requestId`, the oldest first, by their title and nothing else. Only those started
 * by dispatch: anyone's pull request can be given any title. More than one when GitHub was asked again
 * and had taken the first ask after all.
 */
export async function findRuns(gh: Gh, repo: string, requestId: string): Promise<number[]> {
  const query = "event=workflow_dispatch&per_page=100";
  const path = `repos/${repo}/actions/workflows/${WORKFLOW}/runs?${query}`;
  const { workflow_runs } = await askFor<{ workflow_runs: unknown[] }>(
    gh,
    { workflow_runs: isList },
    path,
  );
  type Listed = Pick<Run, "id" | "display_title">;
  const checks = { id: isId, display_title: isText };
  return workflow_runs
    .map((run) => checked<Listed>("answer from GitHub", run, checks))
    .filter((run) => run.display_title === runTitle(requestId))
    .map((run) => run.id)
    .toSorted((a, b) => a - b);
}

/** The oldest of them, which is the one that does the work; null when GitHub lists none. */
export const findRun = async (gh: Gh, repo: string, requestId: string): Promise<number | null> =>
  (await findRuns(gh, repo, requestId))[0] ?? null;

/** The job with the real login (cloud-run.yml), once its lines are no comment. */
const REAL_JOB = /^ {2}agent-on-main:[ \t]*$/m;

/** Whether the workflow on the repo's default branch has the real job; GitHub's refusal is thrown. */
export async function hasRealJob(gh: Gh, repo: string): Promise<boolean> {
  const path = `repos/${repo}/contents/.github/workflows/${WORKFLOW}`;
  return REAL_JOB.test(await ask(gh, path, "-H", "Accept: application/vnd.github.raw+json"));
}

export interface StartOptions {
  tries?: number;
  everyMs?: number;
  /** Ends the looks at once; the start is then unknown, unless its run was found. */
  signal?: AbortSignal;
  /** Called just before GitHub is asked for a run. When it throws, GitHub isn't asked. */
  asking?: () => Promise<void>;
  /**
   * When GitHub was last asked for it, if it was: it may have taken that. So nothing it says now means
   * that there is no run (until a day later, LATE_MS), and it isn't asked again until it has listed none for `againMs` since.
   */
  asked?: Date;
  againMs?: number;
}

/** The starts going on, by request: a second call for one joins the first. */
const starting = new Map<string, Promise<number>>();

/**
 * Starts the run a request asks for, once, and answers its id: one already there is answered, not
 * started again, so nothing is asked for until GitHub has said there is none. GitHub can take a
 * request and still answer with an error, so unless it clearly refused, the run is looked for past
 * any error on the way, and one not found is StartUnknown, not a failure to start. The caller keeps
 * the request and its private key safe first: an engine that stops here finds the run again.
 */
export function startRun(
  gh: Gh,
  repo: string,
  ref: string,
  request: CloudInputs,
  options: StartOptions = {},
): Promise<number> {
  const id = request.request_id;
  const going = starting.get(id);
  if (going) return going;
  const start = startOnce(gh, repo, ref, request, options);
  const started = start.finally(() => starting.delete(id));
  starting.set(id, started);
  return started;
}

async function startOnce(
  gh: Gh,
  repo: string,
  ref: string,
  request: CloudInputs,
  { tries = 20, everyMs = 3000, signal, asking, asked, againMs = AGAIN_MS }: StartOptions,
): Promise<number> {
  const search = { gh, repo, id: request.request_id, tries, everyMs, signal };
  /** After an ask GitHub may have taken, its no to anything since isn't one to that. */
  const refuse = (why: string): never => {
    if (asked && Date.now() - asked.getTime() < LATE_MS) {
      const unknown = new StartUnknown(`${NOT_KNOWN}, and it won't start another: ${why}`);
      throw Object.assign(unknown, { refused: true });
    }
    throw new StartRefused(`GitHub started no run: ${why}`);
  };
  const before = await lookFor({ ...search, until: asked ? "answered" : "sure" });
  if (before.id) return before.id;
  if (before.refused) refuse(before.why);
  if (!before.answered) throw new StartUnknown(`${NOT_KNOWN}: ${before.why}`);
  const since = asked ? Date.now() - asked.getTime() : againMs;
  if (since < againMs) throw new StartUnknown(`${NOT_KNOWN}: it lists none yet`);
  await asking?.();
  const started = await dispatch(gh, repo, ref, request).catch((error: Error) => error);
  if (typeof started === "number") return started;
  if ((started as Partial<GithubError>).sure) refuse(started.message);
  const after = await lookFor({ ...search, until: "found" });
  if (after.id) return after.id;
  throw new StartUnknown(`${NOT_KNOWN}: ${after.why || started.message}`);
}

/** How long after it was asked GitHub may still start a run: it drops one that waited a day. */
export const LATE_MS = 24 * 60 * 60_000;

/** How long GitHub must have listed no run before it is asked for one again. */
export const AGAIN_MS = 10 * 60_000;

const NOT_KNOWN = "it isn't known whether GitHub started a run for this";

interface Search {
  gh: Gh;
  repo: string;
  /** The request's id. */
  id: string;
  tries: number;
  everyMs: number;
  signal?: AbortSignal;
  /** Ends at GitHub's first answer, that or a clear refusal, or only once the run is listed. */
  until: "answered" | "sure" | "found";
}

/** Looks for a request's run, past errors; says whether GitHub ever answered, and what went wrong. */
async function lookFor({ gh, repo, id, tries, everyMs, until, signal }: Search) {
  const seen = { id: null as number | null, answered: false, refused: false, why: "" };
  const done = {
    answered: () => seen.answered,
    sure: () => seen.answered || seen.refused,
    found: () => seen.id !== null,
  }[until];
  for (let i = 0; i < tries && !done(); i += 1) {
    if (i > 0) await pause(everyMs, signal);
    if (signal?.aborted) break;
    await findRun(gh, repo, id).then(
      (found) => Object.assign(seen, { id: found, answered: true }),
      (error: Partial<GithubError>) =>
        Object.assign(seen, { why: error.message, refused: error.sure === true }),
    );
  }
  return seen;
}

interface Run {
  id: number;
  path: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
  display_title: string;
}

/** Where a run is: waiting for a machine, running, or done with GitHub's conclusion. */
export interface RunState {
  state: "queued" | "running" | "done";
  conclusion: string | null;
  attempt: number;
}

/** The state of run `id`, which must be of the cloud workflow. */
export async function runState(gh: Gh, repo: string, id: number): Promise<RunState> {
  type State = Pick<Run, "path" | "status" | "conclusion" | "run_attempt">;
  const checks = { path: isText, status: isText, conclusion: orNull(isText), run_attempt: isId };
  const run = await askFor<State>(gh, checks, `repos/${repo}/actions/runs/${id}`);
  // GitHub may add `@ref` to the path.
  if (run.path.split("@")[0] !== `.github/workflows/${WORKFLOW}`) {
    throw new Error(`run ${id} is not a cloud run: it is ${run.path}`);
  }
  const states: Record<string, RunState["state"]> = { completed: "done", in_progress: "running" };
  const state = states[run.status] ?? "queued";
  return { state, conclusion: run.conclusion, attempt: run.run_attempt };
}

/**
 * Asks GitHub to stop a run; one that is already done is left as it is. An ordinary cancel, never
 * a forced one: that skips the step that uploads the saved work.
 */
export async function cancelRun(gh: Gh, repo: string, id: number): Promise<void> {
  await ask(gh, "-X", "POST", `repos/${repo}/actions/runs/${id}/cancel`).catch(async (error) => {
    if ((await runState(gh, repo, id)).state !== "done") throw error;
  });
}

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
  created_at?: string | null;
}

const ARTIFACT: Record<keyof Artifact, Check> = {
  id: isId,
  name: isText,
  expired: (value) => typeof value === "boolean",
  size_in_bytes: (value) => Number.isSafeInteger(value) && (value as number) >= 0,
  created_at: optional(isText),
};

/** A run the engine started: its id, what it asked, and the private key only the engine has. */
export interface StartedRun {
  id: number;
  request: CloudRequest;
  privateKey: string;
}

/** How many of a run's artifacts GitHub lists at once; a job makes 500 at most. */
const [PAGE, PAGES] = [100, 6];

/** What a run has on GitHub by such names, the newest first: by when it was made, since a later one's id may be lower. */
async function handed(
  gh: Gh,
  repo: string,
  run: number,
  isIts: (name: string) => boolean,
): Promise<Artifact[]> {
  const path = `repos/${repo}/actions/runs/${run}/artifacts?per_page=${PAGE}`;
  const all: unknown[] = [];
  for (let page = 1; page <= PAGES && all.length === (page - 1) * PAGE; page += 1) {
    const its = page > 1 ? `${path}&page=${page}` : path;
    all.push(...(await askFor<{ artifacts: unknown[] }>(gh, { artifacts: isList }, its)).artifacts);
  }
  const made = ({ created_at }: Artifact) => Date.parse(created_at ?? "") || 0;
  return all
    .map((one) => checked<Artifact>("answer from GitHub", one, ARTIFACT))
    .filter((one) => isIts(one.name))
    .toSorted((a, b) => made(b) - made(a) || b.id - a.id);
}

/**
 * Fetches and opens one sealed file of a run. NoCloud when its job couldn't open what it was sent, or has no
 * login, so it never started an agent; WorkRefused when the file isn't work of this run.
 */
async function opened(
  gh: Gh,
  repo: string,
  { id, request, privateKey }: StartedRun,
  attempt: number,
  found: Artifact,
): Promise<OpenedResult> {
  if (found.expired) throw new Error(`run ${id}'s result has expired on GitHub`);
  if (found.size_in_bytes > RESULT_BYTES) {
    throw new Error(`run ${id}'s result is ${found.size_in_bytes} bytes, over ${RESULT_BYTES}`);
  }
  // Uploaded as it is, not zipped (`archive: false`), so this is the file itself.
  const sealed = await ask(gh, `repos/${repo}/actions/artifacts/${found.id}/zip`);
  try {
    const text = open(sealed, privateKey, { run: id, attempt, request: request.request_id });
    const why = whyUnopened(text);
    if (why) throw new NoCloud(why);
    return readResult(text, request);
  } catch (error) {
    if (error instanceof NoCloud) throw error;
    throw new WorkRefused((error as Error).message);
  }
}

/** What was read so far of what a run sent while it worked: which files, the newest save, and why one is none. */
export interface Sent {
  read: Set<number>;
  newest?: OpenedResult & { save: number };
  problem?: Error;
  /** Why the last look couldn't have one of them, as one a newer has taken the place of. */
  missed?: GithubError;
}

/** Notes one that was read, as the newest if it is, or why it is none. */
function note(sent: Sent, got: OpenedResult | Error): void {
  if (got instanceof Error) sent.problem = got;
  else if (!got.save) sent.problem = new WorkRefused("it has no number");
  else if (got.save > (sent.newest?.save ?? 0)) sent.newest = { ...got, save: got.save };
}

/**
 * Reads what a run sent while it worked (cloud-send.ts) and wasn't read before, into `sent`: the newest is told
 * by the number inside the seal, never by its name or its place, and one that isn't a save of this run is passed
 * over. One GitHub can't hand over hides none of the others (`missed`); throws why when no newer one was there.
 */
export async function readSent(
  gh: Gh,
  repo: string,
  run: StartedRun,
  attempt: number,
  sent: Sent,
): Promise<void> {
  const before = sent.newest;
  sent.missed = undefined;
  const isIts = (name: string) => isSavedName(attempt, name);
  for (const one of await handed(gh, repo, run.id, isIts)) {
    if (sent.read.has(one.id)) continue;
    const got = await opened(gh, repo, run, attempt, one).catch((error: Error) => error);
    if (got instanceof GithubError) {
      sent.missed ??= got;
      continue;
    }
    sent.read.add(one.id);
    note(sent, got);
  }
  if (sent.missed && sent.newest === before) throw sent.missed;
}

/** A save the engine has read: its number, and the run's attempt, which counts its own. */
export interface SeenSave {
  attempt: number;
  save: number;
}

/** The newest of what a run that is over sent while it worked; throws why, when there is some and none is of use. */
async function standIn(gh: Gh, repo: string, run: StartedRun, attempt: number, isPatient: boolean) {
  const sent: Sent = { read: new Set() };
  await readSent(gh, repo, run, attempt, sent);
  if (isPatient && sent.missed && !sent.missed.gone) throw sent.missed;
  if (!sent.newest && sent.problem) throw sent.problem;
  return sent.newest;
}

/**
 * Fetches and opens what a run that is done handed back, or saved before it was stopped. The newest of what it
 * sent while it worked stands in for a last file that never came, as of a machine that was lost, or one older
 * than what was `seen` of it. NoCloud when its job never started an agent (opened). While `isPatient`, a file
 * GitHub has and can't hand over now is asked for again (throws), before an older one stands in for it.
 */
export async function fetchResult(
  gh: Gh,
  repo: string,
  run: StartedRun,
  seen?: SeenSave,
  isPatient = true,
): Promise<OpenedResult> {
  const { state, conclusion, attempt } = await runState(gh, repo, run.id);
  if (state !== "done") throw new Error(`run ${run.id} is still ${state}`);
  const least = seen?.attempt === attempt ? seen.save : 0;
  const last = await lastFile(gh, repo, run, attempt);
  if (last instanceof GithubError && isPatient && !last.gone) throw last;
  // One without a number is of a job that sends nothing on the way.
  if (last && !(last instanceof Error) && (last.save ?? least) >= least) return last;
  const newest = await standIn(gh, repo, run, attempt, isPatient);
  if (newest && newest.save >= least) return newest;
  if (last instanceof Error) throw last;
  throw new Error(`run ${run.id} (${conclusion}) left no result`);
}

/** The file a job uploads as it ends, or why GitHub can't hand it over; undefined for none. */
async function lastFile(gh: Gh, repo: string, run: StartedRun, attempt: number) {
  const [last] = await handed(gh, repo, run.id, (name) => name === resultName(attempt));
  if (!last) return undefined;
  return opened(gh, repo, run, attempt, last).catch((error: Error) => {
    if (error instanceof GithubError) return error;
    throw error;
  });
}

/**
 * Puts a result's commits on the attempt's branch in its private clone, as if a local worker had
 * made them there. What they come to unpacked is checked first (checkPack), before git spends the
 * Mac's memory on them; then git checks every object and that none is missing (`--strict`).
 * Nothing of the job's is run, and only the branch can point at them.
 */
export async function takeIn(
  clone: Clone,
  attempt: Attempt,
  result: CloudResult,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (result.branch !== attempt.branch) {
    throw new Error(`the work is for ${result.branch}, not ${attempt.branch}`);
  }
  if (result.base !== clone.base) {
    throw new Error(`the work starts at ${result.base}, not the clone's ${clone.base}`);
  }
  if (!result.pack) {
    if (result.tip !== clone.base) throw new Error("the result names commits it doesn't hold");
    return;
  }
  const g = (...args: string[]) => git(["-C", clone.dir, ...SAFE, ...args], hardened(env));
  const pack = join(clone.gitDir, "objects", "pack", "pack-cloud.pack");
  const bytes = Buffer.from(result.pack, "base64");
  checkPack(bytes);
  await writeFile(pack, bytes, { mode: 0o600 });
  await g("index-pack", "--strict", "--threads=1", pack);
  await g("update-ref", `refs/heads/${attempt.branch}`, result.tip);
}

/**
 * Pushes the work of a run that ended well, by the engine, past the same checks a local run's gets
 * (claude-adapter.ts): the PR's words and every object scanned for secrets, its history, its size.
 * Throws, with nothing pushed, when any fails. Answers the commit pushed, or null, with nothing
 * pushed, when the agent asked for no PR.
 */
export async function pushWork(
  clone: Clone,
  attempt: Attempt,
  result: CloudResult,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  if (!result.finished || result.exit !== 0) {
    throw new Error("the run didn't end well, so its work is kept but not pushed");
  }
  if (result.problem) {
    throw new Error(`some of the run's work is missing, so nothing was pushed: ${result.problem}`);
  }
  if (result.body === null) return null;
  const secret = findSecret(`${result.title ?? ""}\n${result.body}`);
  if (secret) throw new Error(`its PR's title or body holds what looks like a secret: ${secret}`);
  await refuseNames((await clone.apart?.()) ?? null, OF_PR, `${result.title}\n${result.body}`);
  await takeIn(clone, attempt, result, env);
  return serial(clone.mirror, async () => {
    const made = await harvest(clone, attempt, env);
    await checkIncoming(clone, made, env);
    const tip = await withoutMentions(clone, made, env);
    await pushIncoming(clone, attempt, tip, env);
    return tip;
  });
}
