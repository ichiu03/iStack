// The cloud run's job (engine/src/conductor/cloud-job.ts) run whole, here, with the pretend Claude
// and a local repository: what it seals, that it prints none of it, and that a run stopped midway leaves its
// work. What only GitHub's machine has (the agent's own user, the upload) is proven by a real run.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { outputMark } from "../../test-support/pretend-cloud-claude.ts";
import { type CloudRequest, readResult, requestComment } from "../src/conductor/cloud-result.ts";
import { newKeys, open } from "../src/conductor/cloud-seal.ts";

const root = join(import.meta.dirname, "..", "..");
const SLOW = 30_000;
const keys = newKeys();
let dir: string;
let base: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-cloud-job-"));
  const seed = join(dir, "seed");
  await mkdir(seed);
  await mkdir(join(dir, "home"));
  await writeFile(join(seed, "README.md"), "hello\n");
  git(seed, "init", "-q", "-b", "main");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "init");
  base = git(seed, "rev-parse", "HEAD");
});

/** Asks `pkill` or `pgrep` about the agent this test's job started; true when it found one. */
const agentProcess = (tool: string, ...args: string[]) =>
  spawnSync(tool, [...args, "-f", join(dir, "home", "agent.ts")]).status === 0;

afterEach(async () => {
  agentProcess("pkill", "-KILL"); // a job killed outright leaves it running
  await rm(dir, { recursive: true, force: true });
});

const requestFor = (brief: string): CloudRequest => ({
  request_id: randomUUID(),
  public_key: keys.publicKey,
  base,
  branch: "istack/0/pretend/1",
  brief,
});

/** The job on the event `event`: its process, and a promise of its exit code and all it printed. */
async function job(event: object) {
  const eventFile = join(dir, "event.json");
  await writeFile(eventFile, JSON.stringify(event));
  const agent = join(root, "test-support", "pretend-cloud-claude.ts");
  const child = spawn(
    process.execPath,
    [join(root, "engine", "src", "conductor", "cloud-job.ts"), agent],
    {
      env: {
        PATH: process.env.PATH,
        GITHUB_EVENT_PATH: eventFile,
        GITHUB_RUN_ID: "77",
        GITHUB_RUN_ATTEMPT: "1",
        CLOUD_JOB_HOME: join(dir, "home"),
        CLOUD_JOB_REPO: join(dir, "seed"),
        CLOUD_JOB_OUT: join(dir, "out"),
        CLOUD_JOB_SAVE_MS: "200",
      },
    },
  );
  let printed = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      printed += chunk;
    });
  }
  const ended = new Promise<{ code: number | null; printed: string }>((resolve) =>
    child.once("close", (code) => resolve({ code, printed })),
  );
  return { child, ended };
}

const sealedFile = () => readFile(join(dir, "out", "cloud-run-1.sealed"), "utf8");
const opened = async (request: CloudRequest) => {
  const from = { run: 77, attempt: 1, request: request.request_id };
  return readResult(open(await sealedFile(), keys.privateKey, from), request);
};

it(
  "seals the agent's commits, PR, conversation and cost, and prints none of it",
  async () => {
    const request = requestFor("The brief. BRIEF-1234");
    const mark = outputMark(request.brief);
    const { code, printed } = await (await job({ inputs: request })).ended;
    expect(code).toBe(0);
    const result = await opened(request);
    expect(result).toMatchObject({ finished: true, exit: 0, problem: null, costUsd: 0.03 });
    expect(result.tip).not.toBe(base);
    expect(result.title).toBe(`Pretend work ${mark}\n`);
    expect(result.body).toContain(mark);
    expect(result.conversation).toContain("BRIEF-1234");
    const outside = `${printed}\n${await sealedFile()}`;
    for (const hidden of ["BRIEF-1234", mark, request.branch])
      expect(outside).not.toContain(hidden);
    expect(printed).toBe("The agent is running.\nThe agent ended. Its work is sealed.\n");
  },
  SLOW,
);

it.each(["SIGINT", "SIGKILL"] as const)(
  "leaves the work so far when it is stopped midway (%s)",
  async (signal) => {
    const request = requestFor("Take your time.\npretend: slow");
    // As a PR's description carries it.
    const body = `Words.\n${requestComment(request)}`;
    const { child, ended } = await job({ pull_request: { body } });
    const saved = async () => (await opened(request).catch(() => null))?.conversation ?? "";
    await expect.poll(saved, { timeout: SLOW - 5000 }).toContain("saved a first commit");
    child.kill(signal);
    await ended;
    const result = await opened(request);
    expect(result).toMatchObject({ finished: false, exit: null });
    expect(result.tip).not.toBe(base);
    expect(result.pack).not.toBe("");
    if (signal === "SIGINT") expect(agentProcess("pgrep")).toBe(false);
  },
  SLOW,
);

it("does nothing when a PR's description asks for no run", async () => {
  const { code, printed } = await (await job({ pull_request: { body: "Just words." } })).ended;
  expect({ code, printed }).toEqual({ code: 0, printed: "No run was asked for.\n" });
  await expect(sealedFile()).rejects.toThrow("ENOENT");
});

it("says only that it couldn't start when the request isn't valid", async () => {
  const request = { ...requestFor("BRIEF-1234"), public_key: "BRIEF-1234" };
  const { code, printed } = await (await job({ inputs: request })).ended;
  expect(code).toBe(1);
  expect(printed).toBe("The job couldn't start: its request or its settings aren't valid.\n");
});
