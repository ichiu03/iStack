// The job of a cloud run (.github/workflows/cloud-run.yml), on a GitHub machine: clones the repo,
// runs the agent on the request's branch, and seals its commits, PR text, conversation and cost to
// the engine's public key (engine/src/conductor/cloud-seal.ts). The workflow uploads that one file.
//
// The repo is public, so this prints only its own fixed words: never the brief, the branch, a line
// of the agent's or an error's message, which could quote any of them. Those go in the sealed file.
//
// Work is saved as it goes: the file is sealed again every few seconds when anything changed, so a
// run stopped midway still leaves the last save, and the workflow uploads it.
//
// The agent runs as another user (CLOUD_JOB_USER, made by the workflow) with no sudo, in an
// environment of its own: it can't read this process or the runner's, whose memory holds GitHub's
// token, nor write the sealed file or the files later steps take their environment from. git reads
// its clone only as that user, so nothing the clone's config names runs as this one.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type CloudRequest,
  type CloudResult,
  CONVERSATION_BYTES,
  requestIn,
} from "../engine/src/conductor/cloud-result.ts";
import { resultName } from "../engine/src/conductor/cloud-run.ts";
import { seal } from "../engine/src/conductor/cloud-seal.ts";
import { PR_LIMITS, PUSH_LIMITS } from "../engine/src/conductor/isolation.ts";

const { env } = process;
const need = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
};

/** Where the agent works: its home, the clone in it, and the folder it leaves its PR text in. */
const home = need("CLOUD_JOB_HOME");
const repo = join(home, "repo");
const outbox = join(home, "outbox");
const user = env.CLOUD_JOB_USER;
const out = need("CLOUD_JOB_OUT");
const saveMs = Number(env.CLOUD_JOB_SAVE_MS ?? 5000);

/** The command line that runs `command` in `dir` as the agent's user, in an environment of its own. */
function asAgent(dir: string, command: string[]): [string, string[]] {
  const vars = [`PATH=${env.PATH}`, `HOME=${home}`, "LANG=C.UTF-8", "GIT_TERMINAL_PROMPT=0"];
  const inDir = ["sh", "-c", 'cd "$1" && shift && exec "$@"', "sh", dir, ...command];
  const line = ["env", "-i", ...vars, ...inDir];
  return user ? ["sudo", ["-n", "-u", user, "--", ...line]] : ["env", line.slice(1)];
}

/** Runs a command as the agent to its end; answers its output, at most `most` bytes. */
function run(command: string[], { dir = home, input = "", most = 1024 * 1024 } = {}) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(...asAgent(dir, command), { cwd: "/", stdio: ["pipe", "pipe", "ignore"] });
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdin.on("error", () => {}); // it ended without reading it all: its exit says how
    child.stdin.end(input);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= most) chunks.push(chunk);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (size > most) reject(new Error("over the limit"));
      else if (code !== 0) reject(new Error("failed"));
      else resolve(Buffer.concat(chunks));
    });
  });
}

const git = async (...args: string[]) =>
  (await run(["git", ...args], { dir: repo })).toString().trim();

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
    // Bytes that aren't UTF-8 (a character cut in two) become U+FFFD, three bytes each.
    const last = Buffer.concat(this.#chunks).subarray(-CONVERSATION_BYTES).toString();
    return Buffer.byteLength(last) <= CONVERSATION_BYTES
      ? last
      : Buffer.from(last)
          .subarray(-CONVERSATION_BYTES + 3)
          .toString()
          .replace(/^\uFFFD+/, "");
  }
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

/** A file in the agent's outbox, read as the agent; empty when there is none. */
const asked = (name: string, most: number) =>
  run(["sh", "-c", 'if [ -e "$1" ]; then cat "$1"; fi', "sh", join(outbox, name)], { most });

/** The run's sealed file: what it holds so far, and how it is written. */
class Work {
  readonly #request: CloudRequest;
  readonly #from: { run: number; attempt: number; request: string };
  readonly conversation = new Conversation();
  /** The commits last packed, kept so an unchanged branch isn't packed again. */
  #packed = { tip: "", pack: "" };
  #saved = "";
  #queue: Promise<void> = Promise.resolve();

  constructor(request: CloudRequest) {
    this.#request = request;
    const [run, attempt] = [Number(need("GITHUB_RUN_ID")), Number(need("GITHUB_RUN_ATTEMPT"))];
    this.#from = { run, attempt, request: request.request_id };
  }

  /** Saves what there is now, after any save still going; skipped when nothing changed. */
  save(end: Partial<Pick<CloudResult, "finished" | "exit" | "problem">> = {}): Promise<void> {
    this.#queue = this.#queue.then(() => this.#save(end));
    return this.#queue;
  }

  async #save(end: Partial<CloudResult>): Promise<void> {
    const { base, branch } = this.#request;
    // First, so the commits read after it are never older than what the agent says it did.
    const [conversation, printed] = [this.conversation.text(), this.conversation.total];
    const problems = end.problem ? [end.problem] : [];
    const or = <T>(what: string, got: Promise<T>, otherwise: T) =>
      got.catch(() => {
        problems.push(what);
        return otherwise;
      });
    const commits = await or("its commits couldn't be read", this.#commits(), {
      tip: base,
      pack: "",
    });
    const none = Buffer.alloc(0);
    const title = await or(
      "its PR title couldn't be read",
      asked("pr-title.txt", PR_LIMITS.title),
      none,
    );
    const body = await or(
      "its PR body couldn't be read",
      asked("pr-body.md", PR_LIMITS.body),
      none,
    );
    const state = JSON.stringify([end, commits.tip, printed, `${title}`, `${body}`]);
    if (state === this.#saved) return;
    const result: CloudResult = {
      finished: false,
      exit: null,
      ...end,
      problem: problems.join("; ") || null,
      base,
      branch,
      ...commits,
      title: `${title}`,
      body: `${body}`,
      conversation,
      costUsd: costIn(conversation),
    };
    // Renamed into place, so the file is always a whole one, however this process ends.
    const file = join(out, resultName(this.#from.attempt));
    await writeFile(
      `${file}.new`,
      seal(JSON.stringify(result), this.#request.public_key, this.#from),
    );
    await rename(`${file}.new`, file);
    this.#saved = state;
  }

  async #commits(): Promise<{ tip: string; pack: string }> {
    const { base, branch } = this.#request;
    const tip = await git("rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
    if (tip === this.#packed.tip) return this.#packed;
    const input = `${tip}\n^${base}\n`;
    const command = ["git", "pack-objects", "--revs", "--stdout", "-q"];
    const pack = await run(command, { dir: repo, input, most: PUSH_LIMITS.bytes });
    this.#packed = { tip, pack: tip === base ? "" : pack.toString("base64") };
    return this.#packed;
  }
}

/** The clone at the request's base, on its branch, and the agent's program where it can read it. */
async function prepare({ base, branch }: CloudRequest, agent: string): Promise<string> {
  const program = join(home, "agent.ts");
  await run(["sh", "-c", 'cat > "$1"', "sh", program], { input: await readFile(agent, "utf8") });
  await run(["mkdir", outbox]);
  // Anonymous: the repo is public, and the agent gets no login to it.
  await run(["git", "clone", "--quiet", need("CLOUD_JOB_REPO"), repo]);
  await git("config", "user.name", "iStack cloud worker");
  await git("config", "user.email", "cloud-worker@istack.invalid");
  await git("switch", "--quiet", "-C", branch, base);
  return program;
}

/** Stops everything the agent started, daemons that left its process group included. */
function stopAgent(child: ChildProcess | undefined): Promise<void> {
  if (!user) {
    try {
      if (child?.pid) process.kill(-child.pid, "SIGKILL");
    } catch {
      // already gone
    }
    return Promise.resolve();
  }
  const kill = spawn("sudo", ["-n", "pkill", "-KILL", "-u", user], { stdio: "ignore" });
  return new Promise((resolve) =>
    kill.once("close", () => resolve()).once("error", () => resolve()),
  );
}

/** Runs the agent to its end, saving as it goes. */
async function work(request: CloudRequest, saved: Work, agent: string): Promise<void> {
  const program = await prepare(request, agent);
  let child: ChildProcess | undefined;
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await stopAgent(child);
    // If this save fails, the last one stands.
    await saved.save().catch(() => {});
    console.log("Stopped. The work so far is saved.");
    process.exit(130);
  };
  // GitHub's cancel: SIGINT, then SIGTERM 7.5 s later, then SIGKILL 2.5 s after that.
  for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, stop);
  await saved.save(); // so even a run stopped at once leaves a file that says so
  const args = ["node", program, "-p", "--output-format", "stream-json", "--add-dir", outbox];
  const started = spawn(...asAgent(repo, args), { cwd: "/", detached: true });
  child = started;
  console.log("The agent is running.");
  started.stdin.on("error", () => {});
  started.stdin.end(request.brief);
  for (const stream of [started.stdout, started.stderr]) {
    stream.on("data", (chunk: Buffer) => saved.conversation.add(chunk));
  }
  const timer = setInterval(() => saved.save().catch(() => {}), saveMs);
  const closed = new Promise((resolve) => started.once("close", resolve));
  const exit = await new Promise<number | null>((resolve, reject) =>
    started.once("exit", resolve).once("error", reject),
  );
  clearInterval(timer);
  if (stopped) return;
  await stopAgent(child); // what it left running, which could hold its output open
  await closed;
  await saved.save({ finished: true, exit });
  console.log("The agent ended. Its work is sealed.");
}

async function main(): Promise<number> {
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
    await saved.save({ problem: "the job failed before the agent ended" });
    console.log("The job failed. What there was of its work is sealed.");
    return 1;
  }
}

process.exitCode = await main().catch(() => {
  console.log("The job couldn't start: its request or its settings aren't valid.");
  return 1;
});
