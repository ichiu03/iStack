// The engine's side of a run on a GitHub Actions machine (.github/workflows/cloud-run.yml): starts
// it, finds it, reads its state, stops it, fetches what it sealed, and puts its commits where a
// local run's would be, in the private clone the engine made for the attempt (isolatedClone). From
// there they go the way every worker's work goes: snapshot (harvest), secret scan (checkIncoming),
// push by the engine (pushIncoming). The job can't push, and nothing it returns is trusted.
//
// Not wired in yet: no worker uses it (docs/plans/istack-plus-pstack-build.md, 2.1).
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Attempt } from "../api.ts";
import type { Gh } from "../gh.ts";
import { type CloudRequest, type CloudResult, INPUT_CHARS, readResult } from "./cloud-result.ts";
import { open } from "./cloud-seal.ts";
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

const WORKFLOW = "cloud-run.yml";
/** The most a sealed file may weigh: a full pack, PR and conversation, encoded twice. */
const RESULT_BYTES = 60 * 1024 * 1024;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The sealed file's name, which is also its artifact's: one per attempt of a run. */
export const resultName = (attempt: number) => `cloud-run-${attempt}.sealed`;

/**
 * Starts a run by dispatch, which works once the workflow is on the default branch; `ref` is the
 * branch whose workflow and job script run, so always the default one. Answers the run's id when
 * GitHub gives it. https://docs.github.com/en/rest/actions/workflows
 */
export async function dispatch(
  gh: Gh,
  repo: string,
  ref: string,
  request: CloudRequest,
): Promise<number | null> {
  const chars = JSON.stringify(request).length;
  if (chars > INPUT_CHARS) {
    throw new Error(
      `the brief is too long for a cloud run: ${chars} characters, over ${INPUT_CHARS}`,
    );
  }
  const inputs = Object.entries(request).flatMap(([name, value]) => [
    "-f",
    `inputs[${name}]=${value}`,
  ]);
  const path = `repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`;
  const how = ["-X", "POST", "-f", `ref=${ref}`, "-F", "return_run_details=true"];
  const answer = await gh(["api", path, ...how, ...inputs]);
  return answer.trim()
    ? ((JSON.parse(answer).workflow_run_id as number | undefined) ?? null)
    : null;
}

/** The workflow's latest runs' ids. */
async function runIds(gh: Gh, repo: string): Promise<number[]> {
  const path = `repos/${repo}/actions/workflows/${WORKFLOW}/runs?per_page=30`;
  const { workflow_runs } = JSON.parse(await gh(["api", path])) as { workflow_runs: Run[] };
  return workflow_runs.map((run) => run.id);
}

/**
 * Starts a run with `ask` and answers its id: the one `ask` got from GitHub, else the workflow's
 * one new run. Throws when none appears, or more than one, since then nothing says which it is.
 */
export function startRun(
  gh: Gh,
  repo: string,
  ask: () => Promise<number | null>,
  { tries = 20, everyMs = 3000 } = {},
): Promise<number> {
  return serial(`cloud-run ${repo}`, async () => {
    const before = new Set(await runIds(gh, repo));
    const id = await ask();
    if (id) return id;
    for (let i = 0; i < tries; i += 1) {
      const found = (await runIds(gh, repo)).filter((one) => !before.has(one));
      if (found.length > 1) throw new Error(`can't tell which run is ours: ${found.join(", ")}`);
      if (found[0]) return found[0];
      await pause(everyMs);
    }
    throw new Error("GitHub started no run");
  });
}

interface Run {
  id: number;
  path: string;
  status: string;
  conclusion: string | null;
  run_attempt: number;
}

/** Where a run is: waiting for a machine, running, or done with GitHub's conclusion. */
export interface RunState {
  state: "queued" | "running" | "done";
  conclusion: string | null;
  attempt: number;
}

/** The state of run `id`, which must be of the cloud workflow. */
export async function runState(gh: Gh, repo: string, id: number): Promise<RunState> {
  const run = JSON.parse(await gh(["api", `repos/${repo}/actions/runs/${id}`])) as Run;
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
  await gh(["api", "-X", "POST", `repos/${repo}/actions/runs/${id}/cancel`]).catch(
    async (error) => {
      if ((await runState(gh, repo, id)).state !== "done") throw error;
    },
  );
}

interface Artifact {
  id: number;
  name: string;
  expired: boolean;
  size_in_bytes: number;
}

/** A run the engine started: its id, what it asked, and the private key only the engine has. */
export interface StartedRun {
  id: number;
  request: CloudRequest;
  privateKey: string;
}

/** Fetches and opens what a run that is done handed back, or saved before it was stopped. */
export async function fetchResult(gh: Gh, repo: string, run: StartedRun): Promise<CloudResult> {
  const { state, conclusion, attempt } = await runState(gh, repo, run.id);
  if (state !== "done") throw new Error(`run ${run.id} is still ${state}`);
  const listed = await gh(["api", `repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`]);
  const { artifacts } = JSON.parse(listed) as { artifacts: Artifact[] };
  const found = artifacts.find((one) => one.name === resultName(attempt));
  if (!found) throw new Error(`run ${run.id} (${conclusion}) left no result`);
  if (found.expired) throw new Error(`run ${run.id}'s result has expired on GitHub`);
  if (found.size_in_bytes > RESULT_BYTES) {
    throw new Error(`run ${run.id}'s result is ${found.size_in_bytes} bytes, over ${RESULT_BYTES}`);
  }
  // Uploaded as it is, not zipped (`archive: false`), so this is the file itself.
  const sealed = await gh(["api", `repos/${repo}/actions/artifacts/${found.id}/zip`]);
  const from = { run: run.id, attempt, request: run.request.request_id };
  return readResult(open(sealed, run.privateKey, from), run.request);
}

/**
 * Puts a result's commits on the attempt's branch in its private clone, as if a local worker had
 * made them there. git checks every object and that none is missing (`--strict`); nothing of the
 * job's is run, and only the branch can point at them.
 */
export async function takeIn(
  clone: Clone,
  attempt: Attempt,
  result: CloudResult,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (result.base !== clone.base) {
    throw new Error(`the work starts at ${result.base}, not the clone's ${clone.base}`);
  }
  if (!result.pack) {
    if (result.tip !== clone.base) throw new Error("the result names commits it doesn't hold");
    return;
  }
  const g = (...args: string[]) => git(["-C", clone.dir, ...SAFE, ...args], hardened(env));
  const pack = join(clone.gitDir, "objects", "pack", "pack-cloud.pack");
  await writeFile(pack, Buffer.from(result.pack, "base64"), { mode: 0o600 });
  await g("index-pack", "--strict", pack);
  await g("update-ref", `refs/heads/${attempt.branch}`, result.tip);
}

/**
 * Pushes the work of a run that ended well, by the engine, past the same checks a local run's gets
 * (claude-adapter.ts): the PR's words and every object scanned for secrets, its history, its size.
 * Throws, with nothing pushed, when any fails. Answers the commit pushed.
 */
export async function pushWork(
  clone: Clone,
  attempt: Attempt,
  result: CloudResult,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  if (!result.finished || result.exit !== 0) {
    throw new Error("the run didn't end well, so its work is kept but not pushed");
  }
  const secret = findSecret(`${result.title}\n${result.body}`);
  if (secret) throw new Error(`its PR's title or body holds what looks like a secret: ${secret}`);
  await takeIn(clone, attempt, result, env);
  return serial(clone.mirror, async () => {
    const tip = await harvest(clone, attempt, env);
    await checkIncoming(clone, tip, env);
    await pushIncoming(clone, attempt, tip, env);
    return tip;
  });
}
