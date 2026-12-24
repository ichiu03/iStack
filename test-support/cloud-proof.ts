// Proves the cloud run (.github/workflows/cloud-run.yml, engine/src/conductor/cloud-run.ts) on
// real GitHub machines, with the pretend Claude, from an open PR that changes the workflow:
//
//   node test-support/cloud-proof.ts start <commit|secret|slow> --pr <n> --dir <folder>
//   gh run watch <the id it prints>        (for slow: `cancel slow` once the agent is running)
//   node test-support/cloud-proof.ts collect <commit|secret|slow> --pr <n> --dir <folder>
//   node test-support/cloud-proof.ts clear --pr <n>
//
// `start` puts a request in the PR's description, which starts a run; `clear` takes it out.
// `collect` fetches the sealed work, looks for the brief's and the output's marks in everything
// public about the run, and hands the work to the engine's real scan and push. The push goes to a
// stand-in for GitHub, a bare copy of the repo in `--dir`, so a proof never makes a branch on the
// real one. Each line it prints is a check; it exits 1 when one fails. `--dir` holds the runs'
// private keys: a folder of your own, outside the repo.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Attempt } from "../engine/src/api.ts";
import { type CloudResult, requestComment } from "../engine/src/conductor/cloud-result.ts";
import {
  cancelRun,
  fetchResult,
  pushWork,
  runState,
  type StartedRun,
  takeIn,
} from "../engine/src/conductor/cloud-run.ts";
import { newKeys } from "../engine/src/conductor/cloud-seal.ts";
import { type Clone, discard, isolatedClone } from "../engine/src/conductor/isolation.ts";
import { runGh } from "../engine/src/gh.ts";
import { NOTHING, outputMark } from "./pretend-cloud-claude.ts";

const REPO = "ichiu03/iStack";
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { pr: { type: "string" }, dir: { type: "string" } },
});
const [action = "", scenario = ""] = positionals;
const gh = runGh();
const dir = resolve(values.dir ?? ".");
const stateFile = join(dir, `${scenario}.json`);

interface Proof extends StartedRun {
  briefMark: string;
}

/** Puts `comment` in the PR's description in place of any request there. */
async function describe(comment: string): Promise<null> {
  const path = `repos/${REPO}/pulls/${Number(values.pr)}`;
  const { body } = JSON.parse(await gh(["api", path])) as { body: string | null };
  const words = (body ?? "").replace(/\s*<!-- istack-cloud-run .*? -->/g, "").trimEnd();
  await gh(["api", "-X", "PATCH", path, "-f", `body=${words}${comment && `\n\n${comment}`}\n`]);
  return null;
}

/**
 * The workflow's latest runs. A run a pull request started can't carry the request's id in its
 * title, as the engine's own do (findRun), so `start` takes the new one; its result says if that was right.
 */
async function runIds(): Promise<number[]> {
  const path = `repos/${REPO}/actions/workflows/cloud-run.yml/runs?per_page=30`;
  const { workflow_runs } = JSON.parse(await gh(["api", path]));
  return workflow_runs.map((run: { id: number }) => run.id);
}

async function start(): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const main = JSON.parse(await gh(["api", `repos/${REPO}/git/ref/heads/main`]));
  const briefMark = `BRIEF-${randomUUID()}`;
  const { publicKey, privateKey } = newKeys();
  const request = {
    request_id: randomUUID(),
    public_key: publicKey,
    base: main.object.sha as string,
    branch: `istack/0/cloud-proof-${scenario}/1`,
    model: "pretend",
    effort: "low" as const,
    usd: "1",
    brief: `Do the pretend work. ${briefMark}\npretend: reach\npretend: ${scenario}\n`,
  };
  const before = await runIds();
  await describe(requestComment(request));
  let id: number | undefined;
  while (!id) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    id = (await runIds()).find((one) => !before.includes(one));
  }
  const proof: Proof = { id, request, privateKey, briefMark };
  await writeFile(stateFile, JSON.stringify(proof), { mode: 0o600 });
  console.log(`run ${id}: https://github.com/${REPO}/actions/runs/${id}`);
}

let failed = false;
function check(what: string, passed: boolean, detail = ""): void {
  failed ||= !passed;
  console.log(`${passed ? "PASS" : "FAIL"}  ${what}${detail && ` (${detail})`}`);
}

/** Whether `text` holds `mark`, as it is or in base64 (at any of the three alignments). */
const holds = (text: string, mark: string) =>
  text.includes(mark) ||
  [0, 1, 2].some((shift) =>
    text.includes(
      Buffer.from("x".repeat(shift) + mark)
        .toString("base64")
        .slice(4, -4),
    ),
  );

/** Everything anyone can read about the run: its records, its whole log and its raw artifacts. */
async function publicText(id: number): Promise<Record<string, string>> {
  const path = `repos/${REPO}/actions/runs/${id}`;
  const zip = join(dir, `log-${id}.zip`);
  const most = { maxBuffer: 256 * 1024 * 1024 };
  await writeFile(zip, execFileSync("gh", ["api", `${path}/logs`], most));
  const listed = await gh(["api", `${path}/artifacts`]);
  const { artifacts } = JSON.parse(listed) as { artifacts: { id: number }[] };
  const raw = artifacts.map((one) =>
    execFileSync("gh", ["api", `repos/${REPO}/actions/artifacts/${one.id}/zip`], most),
  );
  return {
    log: execFileSync("unzip", ["-p", zip], most).toString("latin1"),
    artifact: Buffer.concat(raw).toString("latin1"),
    records: `${await gh(["api", path])}${await gh(["api", `${path}/jobs`])}${listed}`,
  };
}

/** Removes what the engine's side made for the run, some of it outside `--dir`. */
let tidy = async (): Promise<unknown> => null;

/**
 * The engine's place for the run's work: a private clone, whose "GitHub" is a local bare copy. All
 * of it made afresh, so what an earlier `collect` pushed there doesn't count.
 */
async function engineSide(branch: string) {
  const place = join(dir, `${scenario}-engine`);
  await rm(place, { recursive: true, force: true });
  const origin = join(place, "stand-in.git");
  execFileSync("git", ["clone", "-q", "--bare", `https://github.com/${REPO}.git`, origin]);
  const attempt = {
    repo: REPO,
    number: 0,
    attempt: 1,
    branch,
    worktree: join(place, "work", "run"),
    log: join(place, "run.log"),
    session: randomUUID(),
  } as Attempt;
  const dirs = { mirrorsDir: join(place, "mirrors"), workDir: join(place, "work") };
  const places = { ...dirs, remote: () => origin };
  const clone = await isolatedClone(places, attempt, process.env);
  tidy = () => discard(places, attempt, process.env);
  const refs = () =>
    execFileSync("git", ["-C", origin, "for-each-ref"], { encoding: "utf8" }).trim();
  return { attempt, clone, refs };
}

const files = (clone: Clone, tip: string) =>
  execFileSync("git", ["-C", clone.dir, "diff", "--name-only", clone.base, tip], {
    encoding: "utf8",
  }).trim();

/** What each scenario must end in, once its work is back: pushed, stopped by the scan, or saved. */
const ENDS: Record<string, (result: CloudResult, conclusion: string | null) => Promise<void>> = {
  async commit(result) {
    const { attempt, clone, refs } = await engineSide(result.branch);
    const tip = await pushWork(clone, attempt, result, process.env);
    check(
      "the engine's scan passed it and the engine pushed it",
      refs().includes(tip ?? "none"),
      `${tip}`,
    );
    check("the commit holds the agent's file", files(clone, `${tip}`) === "pretend-work.md");
    check("it ended well and its cost came back", result.finished && result.agentSaysUsd === 0.03);
  },
  async secret(result) {
    const { attempt, clone, refs } = await engineSide(result.branch);
    const before = refs();
    const why = await pushWork(clone, attempt, result, process.env).then(
      () => "it was pushed",
      (error: Error) => error.message,
    );
    check("the engine's scan caught the secret", why.includes("a GitHub token in notes.md"), why);
    check("nothing was pushed", refs() === before);
  },
  async slow(result, conclusion) {
    const { attempt, clone, refs } = await engineSide(result.branch);
    const before = refs();
    check("GitHub stopped it midway", conclusion === "cancelled" && !result.finished);
    await takeIn(clone, attempt, result, process.env);
    const saved = files(clone, result.tip);
    check("the commit saved up to then came back", saved === "pretend-work.md", saved);
    await pushWork(clone, attempt, result, process.env).catch(() => {});
    check("work of a stopped run isn't pushed", refs() === before);
  },
};

async function collect(): Promise<void> {
  const proof = JSON.parse(await readFile(stateFile, "utf8")) as Proof;
  const { conclusion } = await runState(gh, REPO, proof.id);
  const result = await fetchResult(gh, REPO, proof);
  const outMark = outputMark(proof.request.brief);
  console.log(
    `run ${proof.id} (${conclusion}): https://github.com/${REPO}/actions/runs/${proof.id}`,
  );
  const marks = { "the brief's": proof.briefMark, "the output's": outMark };
  const seen = await publicText(proof.id);
  check("the whole log was read", /The agent is running\./.test(seen.log ?? ""));
  for (const [whose, mark] of Object.entries(marks)) {
    check(`${whose} mark is in the opened work`, result.conversation.includes(mark));
    for (const [where, text] of Object.entries(seen)) {
      const size = `${text.length} characters searched`;
      check(`${whose} mark isn't in the public ${where}`, text !== "" && !holds(text, mark), size);
    }
  }
  const push = /git push exited with (\d+): ([^"]*)/.exec(result.conversation);
  check("the agent's own git push was refused", Number(push?.[1]) > 0, push?.[2]?.trim());
  const said = /"text":"((?:of the runner's )?I can reach [^"]*)"/.exec(result.conversation)?.[1];
  check("the agent can reach nothing of the runner's", said === NOTHING, said);
  const who = /"text":"I am (\S+), with ([^"]*)"/.exec(result.conversation);
  check("the agent is a user of its own", who?.[1] === "agent", who?.[1]);
  const vars = who?.[2]?.split(" ") ?? ["none seen"];
  const theirs = vars.filter((name) => /^(GITHUB|RUNNER|ACTIONS|CLOUD|INPUT|none)/.test(name));
  check("it has none of the job's variables", theirs.length === 0, theirs.join(" "));
  await (ENDS[scenario]?.(result, conclusion) ?? Promise.resolve()).finally(() => tidy());
  const branches = `repos/${REPO}/git/matching-refs/heads`;
  for (const one of [proof.request.branch, "cloud-run-refused"]) {
    const found = (await gh(["api", `${branches}/${one}`])).trim();
    check(`GitHub has no branch ${one}`, found === "[]");
  }
}

async function cancel(): Promise<void> {
  const proof = JSON.parse(await readFile(stateFile, "utf8")) as Proof;
  await cancelRun(gh, REPO, proof.id);
  console.log(`asked GitHub to stop run ${proof.id}`);
}

const actions: Record<string, () => Promise<unknown>> = {
  start,
  cancel,
  collect,
  clear: () => describe(""),
};
const act = actions[action];
if (!act || (action !== "clear" && !(scenario in ENDS)))
  throw new Error("see the top of this file");
await act();
process.exitCode = failed ? 1 : 0;
