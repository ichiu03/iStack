// The cloud run's job (engine/src/conductor/cloud-job.ts) run whole, here, with the pretend Claude
// and a local repository: what it seals, that it prints none of it, and that a run stopped midway leaves its
// work. What only GitHub's machine has (the agent's own user, the upload) is proven by a real run.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { outputMark } from "../../test-support/pretend-cloud-claude.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { sendNowFile } from "../src/conductor/cloud-names.ts";
import {
  type CloudRequest,
  RESULT_BYTES,
  readResult,
  requestComment,
} from "../src/conductor/cloud-result.ts";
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
  model: "pretend",
  effort: "low",
  usd: "1",
  brief,
});

/** The job on the event `event`: its process, and a promise of its exit code and all it printed. */
async function job(event: object, vars: Record<string, string> = {}, openFiles = "") {
  const eventFile = join(dir, "event.json");
  await writeFile(eventFile, JSON.stringify(event));
  const agent = join(root, "test-support", "pretend-cloud-claude.ts");
  const child = spawn(
    "/bin/sh",
    [
      ...["-c", `${openFiles && `ulimit -n ${openFiles} && `}exec "$@"`, "sh", process.execPath],
      ...[join(root, "engine", "src", "conductor", "cloud-job.ts"), agent],
    ],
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
        ISTACK_CLAUDE_TEMP: process.env.ISTACK_CLAUDE_TEMP, // this test run's place, as claudeTemp here says
        ...vars,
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
    expect(result).toMatchObject({ finished: true, exit: 0, problem: null, agentSaysUsd: 0.03 });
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

it(
  "leaves nothing of its own running when it is stopped before there is an agent",
  async () => {
    // A repository that never answers: the clone waits for it for good.
    const calls: Socket[] = [];
    const silent = createServer((socket) => calls.push(socket.on("error", () => {})));
    await new Promise<void>((resolve) => silent.listen(0, "127.0.0.1", resolve));
    const { port } = silent.address() as AddressInfo;
    const request = requestFor("Anything");
    const repo = { CLOUD_JOB_REPO: `https://127.0.0.1:${port}/repo` };
    const { child, ended } = await job({ inputs: request }, repo);
    await expect.poll(() => calls.length, { timeout: SLOW - 5000 }).toBeGreaterThan(0);
    const hungUp = calls.map((call) => new Promise((resolve) => call.once("close", resolve)));
    child.kill("SIGINT");
    expect((await ended).code).toBe(130);
    const cloning = () =>
      spawnSync("pgrep", ["-f", `clone --quiet ${repo.CLOUD_JOB_REPO}`]).status === 0;
    const left = cloning();
    for (const call of calls) call.destroy(); // or it would wait for good
    await Promise.all(hungUp);
    silent.close();
    expect(left).toBe(false);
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
    // The run's one folder outside its home, which a job killed outright can't remove.
    const session = /"session_id":"([^"]+)"/.exec(result.conversation)?.[1] ?? "";
    const left = await readdir(claudeTemp(session)).catch(() => null);
    expect(left === null).toBe(signal === "SIGINT");
    await rm(claudeTemp(session), { recursive: true, force: true });
  },
  SLOW,
);

it(
  "numbers its saves, and has a small pull request sent soon once it isn't written any more",
  async () => {
    const request = requestFor("The brief.\npretend: part\npretend: slow");
    const { child, ended } = await job({ inputs: request });
    const now = () => readFile(sendNowFile(join(dir, "out")), "utf8").catch(() => null);
    const save = () => opened(request).catch(() => null);
    const long = { timeout: SLOW - 5000 };
    await expect.poll(async () => (await save())?.pieces?.["1"], long).toBeTruthy();
    const first = await save();
    expect(first?.steady).toEqual([]);
    await expect.poll(async () => (await save())?.save, long).toBe((first?.save ?? 0) + 3);
    expect(await now()).toBeNull();
    await writeFile(join(dir, "home", "enough"), "");
    await expect.poll(now, long).toBeTruthy();
    const whole = await save();
    expect(whole?.steady).toEqual([1]);
    expect(await now()).toBe(`${whole?.save}`);
    child.kill("SIGINT");
    await ended;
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

/** Runs the job to its end on a brief with these `pretend:` lines; answers what it sealed. */
async function done(extras: string[], vars: Record<string, string> = {}) {
  const request = requestFor(["The brief.", ...extras.map((one) => `pretend: ${one}`)].join("\n"));
  const { code } = await (await job({ inputs: request }, vars)).ended;
  expect(code).toBe(0);
  return opened(request);
}

/** The files a result's commits add, from its pack alone. */
function filesIn({ tip, pack }: { tip: string; pack: string }): string[] {
  const seed = join(dir, "seed");
  execFileSync("git", ["unpack-objects", "-q"], { cwd: seed, input: Buffer.from(pack, "base64") });
  return git(seed, "diff", "--name-only", base, tip).split("\n");
}

describe("what the agent could turn against the job", () => {
  it(
    "is given nothing of the job's environment, and a placeholder for the login",
    async () => {
      const login = `made-up-${randomUUID()}`;
      const { conversation } = await done(["env"], {
        CLAUDE_CODE_OAUTH_TOKEN: login,
        JOB_SECRET: "job-secret-1234",
      });
      expect(conversation).toContain("my environment: ");
      expect(conversation).toContain("istack-cloud-placeholder");
      expect(conversation).toMatch(/ANTHROPIC_BASE_URL[\\":]+http:\/\/127\.0\.0\.1:\d+/);
      for (const hidden of [login, "job-secret-1234", "GITHUB_", "CLOUD_JOB_"])
        expect(conversation).not.toContain(hidden);
    },
    SLOW,
  );

  it(
    "can't have the job run a program of its own from a folder on the job's PATH",
    async () => {
      const bin = join(dir, "planted");
      await mkdir(bin);
      for (const name of ["sudo", "env", "git", "sh", "cat", "find", "pkill", "kill", "node"]) {
        await writeFile(join(bin, name), `#!/bin/sh\necho ${name} >> "${dir}/planted-ran"\n`);
        await chmod(join(bin, name), 0o755);
      }
      const result = await done([], { PATH: `${bin}:/usr/bin:/bin` });
      expect(filesIn(result)).toEqual(["pretend-work.md"]);
      await expect(readFile(join(dir, "planted-ran"))).rejects.toThrow("ENOENT");
    },
    SLOW,
  );

  it(
    "comes back with what is new in packages its repo has files of, and no others",
    async () => {
      const { rest = "", pack } = await done(["packages", "no-pr"]);
      expect(filesIn({ tip: rest, pack })).toEqual([
        ...["fix/node_modules/a.js", "fix/node_modules/b.js", "pretend-work.md"],
      ]);
    },
    SLOW,
  );

  it(
    "comes back uncommitted beside packages that the repo ignores",
    async () => {
      const { rest = "", pack, restProblem } = await done(["ignored-packages", "no-pr"]);
      expect(restProblem).toBeNull();
      expect(filesIn({ tip: rest, pack })).toEqual([".gitignore", "half.md", "pretend-work.md"]);
    },
    SLOW,
  );

  it(
    "comes back uncommitted beside such packages the agent has added by force",
    async () => {
      const its = await done(["ignored-packages", "forced-package", "no-pr"]);
      expect(its.restProblem).toBeNull();
      const files = [".gitignore", "half.md", "pretend-work.md"];
      expect(filesIn({ tip: its.rest ?? "", pack: its.pack })).toEqual(files);
    },
    SLOW,
  );

  it(
    "can't have the job's git run a program its clone's config names",
    async () => {
      const result = await done(["git-config"]);
      await expect(readFile(join(dir, "home", "config-ran"))).rejects.toThrow("ENOENT");
      expect(result.problem).toBe("its latest commits couldn't be read: it failed");
      expect(filesIn(result)).toEqual(["pretend-work.md"]);
    },
    SLOW,
  );

  it.each(["link", "pipe"])(
    "gives up only ordinary files of its outbox (%s)",
    async (kind) => {
      const from = performance.now();
      const { body, title, problem } = await done([kind], { CLOUD_JOB_READ_MS: "60000" });
      expect(body).toBeNull();
      expect(title).toContain("Pretend work");
      expect(problem).toBe("its PR's body couldn't be read: it isn't an ordinary file");
      expect(performance.now() - from).toBeLessThan(20_000);
    },
    SLOW,
  );

  it(
    "can't leave a program running, or hold the job up with one",
    async () => {
      const { finished } = await done(["leftover"]);
      expect(finished).toBe(true);
      const pid = Number(await readFile(join(dir, "home", "leftover.pid"), "utf8"));
      expect(() => process.kill(pid, 0)).toThrow("ESRCH");
    },
    SLOW,
  );
});

describe("work that can't all be read", () => {
  it.each([
    ["too-big", "over 20971520 bytes", "20000"],
    ["stuck", "it took over 1 s", "1000"],
  ])(
    "comes back as it was last saved, with the reason (%s)",
    async (kind, why, limit) => {
      const result = await done([kind], { CLOUD_JOB_READ_MS: limit });
      expect(result.problem).toBe(`its latest commits couldn't be read: ${why}`);
      expect(filesIn(result)).toEqual(["pretend-work.md"]);
    },
    SLOW,
  );

  it(
    "loses only the start of a conversation that would make the file too big to fetch",
    async () => {
      const result = await done(["control-bytes"]);
      expect((await sealedFile()).length).toBeLessThanOrEqual(RESULT_BYTES);
      expect(result.conversation).toContain("total_cost_usd");
      expect(result.agentSaysUsd).toBe(0.03);
      expect(filesIn(result)).toEqual(["pretend-work.md"]);
    },
    SLOW,
  );
});

it(
  "tells no PR asked for from one with nothing in it",
  async () => {
    expect(await done(["no-pr"])).toMatchObject({ title: null, body: null, problem: null });
  },
  SLOW,
);

describe("a stop", () => {
  /** A slow run that has made its first commit, and saves on its own only once an hour. */
  async function committed() {
    const request = requestFor("Take your time.\npretend: slow");
    const running = await job({ inputs: request }, { CLOUD_JOB_SAVE_MS: "3600000" });
    const repo = join(dir, "home", "repo");
    const log = () => spawnSync("git", ["log", "--format=%s"], { cwd: repo }).stdout?.toString();
    await expect.poll(log, { timeout: SLOW - 5000 }).toContain("Add pretend-work.md");
    return { request, ...running };
  }

  it(
    "saves what was done since the last save",
    async () => {
      const { request, child, ended } = await committed();
      expect((await opened(request)).tip).toBe(base);
      child.kill("SIGINT");
      expect((await ended).printed).toContain("Stopped. The work so far is saved.");
      expect(filesIn(await opened(request))).toEqual(["pretend-work.md"]);
    },
    SLOW,
  );

  it(
    "doesn't say the work is saved when it couldn't be",
    async () => {
      const { child, ended } = await committed();
      await chmod(join(dir, "out"), 0o500);
      child.kill("SIGINT");
      const { printed } = await ended;
      await chmod(join(dir, "out"), 0o700);
      expect(printed).toContain("Stopped. The last save stands.");
    },
    SLOW,
  );
});

describe("a job in trouble", () => {
  const lines = "The agent is running.\nThe agent ended. Its work is sealed.\n";

  it(
    "goes on when the agent leaves it no open files, and prints nothing of its own",
    async () => {
      const request = requestFor("Work.\npretend: connections");
      const vars = { CLAUDE_CODE_OAUTH_TOKEN: "made-up", CLOUD_JOB_API: "http://127.0.0.1:1" };
      const { code, printed } = await (await job({ inputs: request }, vars, "60")).ended;
      expect({ code, printed }).toEqual({ code: 0, printed: lines });
      const result = await opened(request);
      expect(result.conversation).toContain("opened its connections");
      expect(filesIn(result)).toEqual(["pretend-work.md"]);
    },
    SLOW,
  );

  it(
    "stops its agent when it breaks, and says so in fixed words",
    async () => {
      const request = requestFor("Take your time.\npretend: slow");
      const late = "setTimeout(() => { throw new Error('BRIEF-1234') }, 5000)";
      const vars = { NODE_OPTIONS: `--import "data:text/javascript,${encodeURIComponent(late)}"` };
      const { code, printed } = await (await job({ inputs: request }, vars)).ended;
      const broke = "The job broke, and stopped its agent. The last save stands.\n";
      expect({ code, printed }).toEqual({ code: 1, printed: `The agent is running.\n${broke}` });
      expect(agentProcess("pgrep")).toBe(false);
      expect(filesIn(await opened(request))).toEqual(["pretend-work.md"]);
    },
    SLOW,
  );

  it(
    "takes a login pasted with its newline, and starts nothing with any other that isn't one line",
    async () => {
      const request = requestFor("Work.");
      const run = async (login: string) =>
        (await job({ inputs: request }, { CLAUDE_CODE_OAUTH_TOKEN: login })).ended;
      expect(await run(" made-up\n")).toEqual({ code: 0, printed: lines });
      const refused = "The job couldn't start: its login isn't one line of plain characters.\n";
      for (const login of ["", "\n", "made\nup", "made up", "made-\u00fcp"])
        expect(await run(login)).toEqual({ code: 1, printed: refused });
    },
    SLOW,
  );
});
