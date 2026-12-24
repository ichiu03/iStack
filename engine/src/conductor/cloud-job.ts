// The job of a cloud run (.github/workflows/cloud-run.yml), on a GitHub machine: clones the repo,
// runs the agent on the request's branch, and seals its commits, PR text, conversation and cost to
// the engine's public key (cloud-seal.ts). The workflow uploads that one file.
//
// The repo is public, so this prints only its own fixed words: never the brief, the branch, a line
// of the agent's or an error's message, which could quote any of them. Those go in the sealed file.
//
// Work is saved as it goes: the file is sealed again every few seconds when anything changed, so a
// run stopped midway still leaves the last save, and the workflow uploads it.
//
// The agent runs as another user (CLOUD_JOB_USER, made by .github/actions/cloud-machine) with no
// sudo and an environment of its own. It must stay unable to become this process's user, which has
// sudo and the Claude login, so:
//   - every program started here is named by its whole path, in a folder only root can write
//     (TOOLS), and gets none of this process's environment;
//   - the login is taken out of the environment at once, and the agent's Claude Code gets a
//     placeholder and a proxy that swaps it (cloud-proxy.ts);
//   - whatever is read of the agent's (its clone, its PR text) is read as the agent, with git told
//     to run nothing the clone names, for a limited time, and at a limited size.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { linuxSandbox } from "../bench/container.ts";
import {
  claudeArgs,
  claudeTemp,
  outbox,
  prFiles,
  RUN_TEMP_DIRS,
  runEnv,
  runTemp,
  type Sandbox,
  sandboxFor,
} from "./claude-worker.ts";
import { type LoginProxy, loginProxy, PLACEHOLDER } from "./cloud-proxy.ts";
import {
  type CloudRequest,
  type CloudResult,
  CONVERSATION_BYTES,
  RESULT_BYTES,
  requestIn,
} from "./cloud-result.ts";
import { resultName } from "./cloud-run.ts";
import { seal } from "./cloud-seal.ts";
import { hardened, PR_LIMITS, PUSH_LIMITS, SAFE } from "./isolation.ts";

const TOOLS = {
  env: "/usr/bin/env",
  git: "/usr/bin/git",
  kill: "/bin/kill",
  pkill: "/usr/bin/pkill",
  rm: "/bin/rm",
  sh: "/bin/sh",
  sudo: "/usr/bin/sudo",
};

const { env } = process;
const login = env.CLAUDE_CODE_OAUTH_TOKEN?.trim(); // pasted with its newline, often
delete env.CLAUDE_CODE_OAUTH_TOKEN;
const need = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
};

const session = randomUUID();
/** Where the agent works: its home, the clone in it, and, beside its "log", its outbox and temp. */
const home = need("CLOUD_JOB_HOME");
const repo = join(home, "repo");
const log = join(home, "run.log");
const temp = runTemp(log);
const user = env.CLOUD_JOB_USER;
const out = need("CLOUD_JOB_OUT");
const saveMs = Number(env.CLOUD_JOB_SAVE_MS ?? 5000);

/** How long reading something of the agent's may take, and getting the repo. */
const READ_MS = Number(env.CLOUD_JOB_READ_MS ?? 20_000);
const CLONE_MS = 300_000;

/** What the agent's programs are found in: this node's folder, which holds its Claude Code too. */
const agentPath = [dirname(process.execPath), "/usr/bin", "/bin"].join(":");

type Vars = Record<string, string | undefined>;

/** The command line that runs `command` in `dir` as the agent's user, with `vars` and no others. */
function asAgent(dir: string, command: string[], vars: Vars): [string, string[]] {
  const all = { PATH: agentPath, HOME: home, LANG: "C.UTF-8", ...vars };
  const set = Object.entries(all).map(([name, value]) => `${name}=${value}`);
  const inDir = [TOOLS.sh, "-c", 'cd "$1" && shift && exec "$@"', "sh", dir, ...command];
  const line = ["-i", ...set, ...inDir];
  return user ? [TOOLS.sudo, ["-n", "-u", user, "--", TOOLS.env, ...line]] : [TOOLS.env, line];
}

/** Starts it at the head of a process group of its own, with none of this process's environment. */
const start = (dir: string, command: string[], vars: Vars = {}) =>
  spawn(...asAgent(dir, command, vars), { cwd: "/", env: {}, detached: true });

/**
 * Runs one of TOOLS as this user (sudo's as root) to its end, whatever that is. Tried again for a
 * while when it can't be started: it stops the agent, which may be what holds every open file.
 */
async function tool(path: string, ...args: string[]): Promise<void> {
  for (let tries = 0; tries < 50; tries += 1) {
    const ran = await new Promise<boolean>((resolve) => {
      const child = spawn(path, args, { env: {}, stdio: "ignore" });
      child.once("error", () => resolve(false)).once("close", () => resolve(true));
    });
    if (ran) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** SIGKILL to the process group `start` made. */
async function killGroup({ pid }: ChildProcess): Promise<void> {
  if (!pid) return;
  if (user) return tool(TOOLS.sudo, "-n", TOOLS.kill, "-KILL", "--", `-${pid}`);
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // already gone
  }
}

/** Why something of the agent's couldn't be read, in words of this file's own. */
class Unread extends Error {}

interface Limits {
  input?: string;
  most?: number;
  ms?: number;
}

/**
 * Runs a command as the agent to its end; answers its output. Stops it, and throws Unread, past
 * `most` bytes or `ms`, so nothing the agent leaves to be read (a pipe, an endless file) holds up
 * the next save.
 */
function run(dir: string, command: string[], limits: Limits = {}, vars: Vars = {}) {
  const { input = "", most = 1024 * 1024, ms = READ_MS } = limits;
  return new Promise<Buffer>((resolve, reject) => {
    const child = start(dir, command, vars);
    const chunks: Buffer[] = [];
    let size = 0;
    const giveUp = (why: string) => {
      clearTimeout(timer);
      reject(new Unread(why));
      killGroup(child);
    };
    const timer = setTimeout(() => giveUp(`it took over ${ms / 1000} s`), ms);
    // First, and `?.` after it: with no open files left, a child has no pipes, only this error.
    child.once("error", () => giveUp("it couldn't be started"));
    child.stdin?.on("error", () => {}); // it ended without reading it all: its exit says how
    child.stdin?.end(input);
    child.stderr?.resume();
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= most) chunks.push(chunk);
      else giveUp(`over ${most} bytes`);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(chunks));
      else reject(new Unread(code === NOT_A_FILE ? "it isn't an ordinary file" : "it failed"));
    });
  });
}

/**
 * git on the agent's clone, as the engine runs it (SAFE, hardened): no hook, monitor or ssh command
 * its config names, and nothing fetched because an object is missing.
 */
const git = (args: string[], limits?: Limits, dir = repo) =>
  run(dir, [TOOLS.git, ...SAFE, ...args], limits, hardened({}));

/** What the agent printed, its last CONVERSATION_BYTES. */
class Conversation {
  #chunks: Buffer[] = [];
  #size = 0;
  /** Bytes ever added, so a save can tell whether there are more. */
  total = 0;

  add(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    this.total += chunk.length;
    while (this.#size - (this.#chunks[0]?.length ?? 0) >= CONVERSATION_BYTES) {
      this.#size -= this.#chunks.shift()?.length ?? 0;
    }
  }

  text(): string {
    return lastBytes(Buffer.concat(this.#chunks), CONVERSATION_BYTES);
  }
}

/** The end of `bytes` as text of at most `most` bytes; what isn't UTF-8 becomes U+FFFD. */
function lastBytes(bytes: Buffer, most: number): string {
  const last = bytes.subarray(-most).toString();
  if (Buffer.byteLength(last) <= most) return last;
  // U+FFFD is three bytes, so text full of it grew.
  return Buffer.from(last)
    .subarray(-most + 3)
    .toString()
    .replace(/^\uFFFD+/, "");
}

/** The cost in the last result event the agent printed (Claude Code's stream-json), or null. */
function costIn(conversation: string): number | null {
  const lines = conversation.split("\n").filter((line) => line.includes("total_cost_usd"));
  for (const line of lines.reverse()) {
    try {
      const cost = (JSON.parse(line) as { total_cost_usd?: unknown }).total_cost_usd;
      if (typeof cost === "number" && cost >= 0) return cost;
    } catch {
      // Not an event of its own: some other line that mentions it.
    }
  }
  return null;
}

/** The exit code of `asked` for something that isn't an ordinary file. */
const NOT_A_FILE = 4;

/** A file of the agent's PR, read as the agent, not through a link; null when there is none. */
async function asked(path: string, most: number): Promise<string | null> {
  const read = `if [ -L "$1" ]; then exit ${NOT_A_FILE}; elif [ -f "$1" ]; then printf y; cat "$1"
    elif [ -e "$1" ]; then exit ${NOT_A_FILE}; fi`;
  const got = await run(home, [TOOLS.sh, "-c", read, "sh", path], { most: most + 1 });
  return got.length ? got.subarray(1).toString() : null;
}

type End = Partial<Pick<CloudResult, "finished" | "exit" | "problem">>;

/** The run's sealed file: what it holds so far, and how it is written. */
class Work {
  readonly #request: CloudRequest;
  readonly #from: { run: number; attempt: number; request: string };
  readonly conversation = new Conversation();
  /** The commits last read whole: what a save that can't read them now falls back to. */
  #commits: { tip: string; pack: string };
  #saved = "";
  #queue: Promise<void> = Promise.resolve();

  constructor(request: CloudRequest) {
    this.#request = request;
    this.#commits = { tip: request.base, pack: "" };
    const [run, attempt] = [Number(need("GITHUB_RUN_ID")), Number(need("GITHUB_RUN_ATTEMPT"))];
    this.#from = { run, attempt, request: request.request_id };
  }

  /** Saves what there is now, after any save still going; skipped when nothing changed. */
  save(end: End = {}): Promise<void> {
    const next = this.#queue.catch(() => {}).then(() => this.#save(end));
    this.#queue = next;
    return next;
  }

  async #save(end: End): Promise<void> {
    // First, so the commits read after it are never older than what the agent says it did.
    const [conversation, printed] = [this.conversation.text(), this.conversation.total];
    const problems = end.problem ? [end.problem] : [];
    const or = <T>(what: string, got: Promise<T>, otherwise: T) =>
      got.catch((error) => {
        problems.push(`${what} couldn't be read: ${(error as Unread).message}`);
        return otherwise;
      });
    await or("its latest commits", this.#readCommits(), undefined);
    const files = prFiles(log);
    const title = await or("its PR's title", asked(files.title, PR_LIMITS.title), null);
    const body = await or("its PR's body", asked(files.body, PR_LIMITS.body), null);
    const problem = problems.join("; ") || null;
    const { base, branch } = this.#request;
    const rest = { finished: false, exit: null, ...end, problem, base, branch, title, body };
    const state = JSON.stringify([rest, this.#commits.tip, printed]);
    if (state === this.#saved) return;
    const agentSaysUsd = costIn(conversation);
    await this.#write({ ...rest, ...this.#commits, conversation, agentSaysUsd });
    this.#saved = state;
  }

  /** Seals the result, its conversation cut until the engine will take it, and puts it in place. */
  async #write(result: CloudResult): Promise<void> {
    const { public_key } = this.#request;
    let sealed = seal(JSON.stringify(result), public_key, this.#from);
    for (let most = CONVERSATION_BYTES / 2; sealed.length > RESULT_BYTES; most = most >> 1) {
      const conversation = lastBytes(Buffer.from(result.conversation), most);
      sealed = seal(JSON.stringify({ ...result, conversation }), public_key, this.#from);
    }
    // Renamed into place, so the file is always a whole one, however this process ends.
    const file = join(out, resultName(this.#from.attempt));
    await writeFile(`${file}.new`, sealed);
    await rename(`${file}.new`, file);
  }

  /** Reads the branch's commits into #commits, which stay as they were when it can't. */
  async #readCommits(): Promise<void> {
    const { base, branch } = this.#request;
    const ref = `refs/heads/${branch}^{commit}`;
    const tip = (await git(["rev-parse", "--verify", ref])).toString().trim();
    if (tip === this.#commits.tip) return;
    const limits = { input: `${tip}\n^${base}\n`, most: PUSH_LIMITS.bytes };
    const pack = await git(["pack-objects", "--revs", "--stdout", "-q"], limits);
    this.#commits = { tip, pack: tip === base ? "" : pack.toString("base64") };
  }
}

/** The agent's own folders, the clone at the request's base, on its branch, and its program. */
async function prepare({ base, branch }: CloudRequest, agent: string): Promise<string[]> {
  const inTemp = [...RUN_TEMP_DIRS, "bin", "npm"].map((name) => join(temp, name));
  const folders = [outbox(log), temp, ...inTemp];
  const make = 'umask 077; mkdir "$@"';
  await run(home, [TOOLS.sh, "-c", make, "sh", ...folders, claudeTemp(session)]);
  const write = (path: string, input: string) =>
    run(home, [TOOLS.sh, "-c", 'cat > "$1"', "sh", path], { input });
  await write(join(temp, "npmrc"), "");
  // Who its commits are by: no one's own name, since this goes to a public machine.
  const identity = 'name = "iStack cloud worker"\n\temail = "cloud-worker@istack.invalid"';
  await write(join(temp, "gitconfig"), `[user]\n\t${identity}\n`);
  // Anonymous: the repo is public, and the agent gets no login to it.
  await git(["clone", "--quiet", need("CLOUD_JOB_REPO"), repo], { ms: CLONE_MS }, home);
  await git(["switch", "--quiet", "-C", branch, base]);
  if (!agent.endsWith(".ts")) return [agent];
  const program = join(home, "agent.ts"); // the checkout is out of the agent's reach
  await write(program, await readFile(agent, "utf8"));
  return [process.execPath, program];
}

/** The agent, once it is started, and what it asks the model through. */
let child: ChildProcess | undefined;
let proxy: LoginProxy | undefined;

/**
 * Stops everything the agent started, daemons that left its process group included, and its way to
 * the model, whose connections give this process back open files.
 */
async function stopAgent(): Promise<void> {
  proxy?.close();
  if (user) await tool(TOOLS.sudo, "-n", TOOLS.pkill, "-KILL", "-u", user);
  else if (child) await killGroup(child);
}

/** Removes the one thing of the run's outside its home. */
const tidy = () => run(home, [TOOLS.rm, "-rf", claudeTemp(session)]).catch(() => {});

/** The agent's environment: a local worker's (runEnv), and where to ask the model, if it may. */
function agentVars(): Vars {
  const own = { HOME: home, LANG: "C.UTF-8", ...(user ? { USER: user, LOGNAME: user } : {}) };
  const model = proxy && {
    ANTHROPIC_BASE_URL: proxy.url,
    CLAUDE_CODE_OAUTH_TOKEN: PLACEHOLDER,
    // Its other calls go straight to Anthropic, where the placeholder is no login.
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  return { ...runEnv(own, temp, repo, session), ...model, PATH: agentPath };
}

/**
 * What the agent's sandbox refuses, as this machine can enforce it (linuxSandbox). The agent's
 * user looks at what is in its clone: this one may not see into its home.
 */
async function sandboxHere(): Promise<Sandbox> {
  const sandbox = sandboxFor(repo, temp, []);
  if (process.platform !== "linux") return sandbox;
  const look = 'for path; do if [ -e "$path" ]; then echo "$path"; fi; done';
  const there = await run(repo, [TOOLS.sh, "-c", look, "sh", ...sandbox.denyWrite]);
  const found = there.toString().split("\n");
  return linuxSandbox(sandbox, repo, (path) => found.includes(String(path)));
}

/** Runs the agent to its end, saving as it goes. */
async function work(request: CloudRequest, saved: Work, agent: string): Promise<void> {
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopAgent();
    await tidy();
    const kept = await saved.save().then(
      () => "The work so far is saved.",
      () => "The last save stands.",
    );
    console.log(`Stopped. ${kept}`);
    process.exit(130);
  };
  // GitHub's cancel: SIGINT, then SIGTERM 7.5 s later, then SIGKILL 2.5 s after that.
  for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, stop);
  const program = await prepare(request, agent);
  await saved.save(); // so even a run stopped at once leaves a file that says so
  proxy = login ? await loginProxy(login, env.CLOUD_JOB_API) : undefined;
  const { model, effort } = request;
  const sandbox = await sandboxHere();
  const args = claudeArgs({ model, effort, session, log }, Number(request.usd), [], sandbox);
  const started = start(repo, [...program, ...args], agentVars());
  child = started;
  const closed = new Promise((resolve) => started.once("close", resolve));
  const exited = new Promise<number | null>((resolve, reject) =>
    started.once("error", reject).once("exit", resolve),
  );
  started.stdin?.on("error", () => {});
  started.stdin?.end(request.brief);
  for (const stream of [started.stdout, started.stderr]) {
    stream?.on("data", (chunk: Buffer) => saved.conversation.add(chunk));
  }
  if (started.pid) console.log("The agent is running.");
  const timer = setInterval(() => saved.save().catch(() => {}), saveMs);
  const exit = await exited.finally(() => clearInterval(timer));
  if (stopped) return;
  await stopAgent(); // what it left running, which could hold its output open
  await closed;
  await tidy();
  await saved.save({ finished: true, exit });
  console.log("The agent ended. Its work is sealed.");
}

async function main(): Promise<number> {
  if (login !== undefined && !/^[\x21-\x7e]+$/.test(login)) {
    console.log("The job couldn't start: its login isn't one line of plain characters.");
    return 1;
  }
  const [agent] = process.argv.slice(2);
  if (!agent) throw new Error("no agent given");
  const request = requestIn(JSON.parse(await readFile(need("GITHUB_EVENT_PATH"), "utf8")));
  if (!request) {
    console.log("No run was asked for.");
    return 0;
  }
  await mkdir(out, { recursive: true, mode: 0o700 });
  const saved = new Work(request);
  try {
    await work(request, saved, agent);
    return 0;
  } catch {
    await stopAgent();
    await tidy();
    await saved.save({ problem: "the job failed before the agent ended" });
    console.log("The job failed. What there was of its work is sealed.");
    return 1;
  }
}

// Node would print the error, which can hold a command line, and leave the agent running.
let broken = false;
process.on("uncaughtException", async () => {
  if (broken) return;
  broken = true;
  await stopAgent().catch(() => {});
  console.log("The job broke, and stopped its agent. The last save stands.");
  process.exit(1);
});

process.exitCode = await main().catch(() => {
  console.log("The job couldn't start: its request or its settings aren't valid.");
  return 1;
});
