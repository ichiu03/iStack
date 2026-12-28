// The job of a cloud run (.github/workflows/cloud-run.yml), on a GitHub machine: clones the repo,
// runs the agent on the request's branch, and seals its commits, PR text, conversation and cost to
// the engine's public key (cloud-seal.ts). The workflow uploads that one file.
//
// The repo is public, so this prints only its own fixed words: never the brief, the branch, a line
// of the agent's or an error's message, which could quote any of them. Those go in the sealed file.
//
// Work is saved as it goes: the file is sealed again every few seconds when anything changed, so a
// run stopped midway still leaves the last save, and the workflow uploads it. While the agent works another
// step sends it on the way (cloud-send.ts), so that a machine that is lost takes only minutes of it along: each
// save has its number inside the seal, and the step hears here when a small pull request is in one.
//
// The agent runs as another user (CLOUD_JOB_USER, made by .github/actions/cloud-machine) with no
// sudo and an environment of its own. It must stay unable to become this process's user, which has
// sudo and the Claude login, so:
//   - every program started here is named by its whole path, in a folder only root can write
//     (TOOLS), and gets none of this process's environment;
//   - the login and the job's key are taken out of the environment at once, and the agent's Claude Code gets a
//     placeholder and a proxy that swaps it (cloud-proxy.ts);
//   - whatever is read of the agent's (its clone, its PR text) is read as the agent, with git told
//     to run nothing the clone names, for a limited time, and at a limited size.
//
// The agent gets what a run on the Mac does (claude-adapter.ts): its playbooks, the repo's packages and
// scripts, an earlier try's saved work, the conversation to go on with, and the run's time limit.
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { linuxSandbox } from "../bench/container.ts";
import { addsTo, NEWEST_TAG, startMerge } from "./clash-run.ts";
import {
  apiFailure,
  claudeArgs,
  claudeTemp,
  lookFile,
  outbox,
  parseEvent,
  planFile,
  playbooksDir,
  prFiles,
  RUN_TEMP_DIRS,
  runEnv,
  runTemp,
  type Sandbox,
  saidFiles,
  sandboxFor,
  scriptsOf,
  skillEditFile,
} from "./claude-worker.ts";
import { resultName, sendNowFile } from "./cloud-names.ts";
import { OtherKey, PARCEL_BYTES, type Parcel, unpack } from "./cloud-parcel.ts";
import { type LoginProxy, loginProxy, PLACEHOLDER } from "./cloud-proxy.ts";
import {
  agentPlaces,
  type CloudEvidence,
  type CloudInputs,
  type CloudRequest,
  type CloudResult,
  CONVERSATION_BYTES,
  EVIDENCE_BYTES,
  MOST_PIECES,
  RESULT_BYTES,
  requestIn,
  TRANSCRIPT_BYTES,
  unopened,
} from "./cloud-result.ts";
import { runTitle } from "./cloud-run.ts";
import { type RunIdentity, seal } from "./cloud-seal.ts";
import { MOST_BYTES } from "./conversations.ts";
import { readCopiesTool } from "./copies-tool.ts";
import { DECISIONS_LIMIT, decisionsFile } from "./decision-log.ts";
import { ELECTRON } from "./electron.ts";
import { evidenceDir, isShownPath } from "./evidence.ts";
import {
  but,
  hardened,
  IN_PACKAGES,
  PR_LIMITS,
  PUSH_LIMITS,
  pnpmProgram,
  SAFE,
  SAVED_TAG,
  SAVER,
} from "./isolation.ts";
import { findPackages, Tracked } from "./packages.ts";
import { piecesDir } from "./piece-take.ts";
import { readPlaybooks } from "./playbooks.ts";
import { INSTALL, lockfileRefusal, preinstallEnv } from "./preinstall.ts";
import { readTool } from "./prove-tool.ts";
import { questionsFile } from "./question-brief.ts";

const TOOLS = {
  env: "/usr/bin/env",
  find: "/usr/bin/find",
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
/** The job's own token, which may only read the repo: it asks GitHub for the run's parcel. */
const token = env.CLOUD_JOB_TOKEN;
delete env.CLOUD_JOB_TOKEN;
/** The job's own private key, which opens the parcel's (cloud-parcel.ts). */
const jobKey = env.CLOUD_JOB_KEY?.trim();
delete env.CLOUD_JOB_KEY;
const need = (name: string) => {
  const value = env[name];
  if (!value) throw new Error(`${name} isn't set`);
  return value;
};

/** Claude Code's session: another one when it starts afresh, since it takes an id only once. */
let session = randomUUID();
/** Where the agent works: its home, the clone in it, and, beside its "log", its outbox and temp. */
const home = need("CLOUD_JOB_HOME");
const { dir: repo, log } = agentPlaces(home);
const temp = runTemp(log);
const playbooks = playbooksDir(log);
/** The conversation it goes on with, in its home. */
const earlier = join(home, "earlier.jsonl");
const user = env.CLOUD_JOB_USER;
const out = need("CLOUD_JOB_OUT");
const saveMs = Number(env.CLOUD_JOB_SAVE_MS ?? 5000);

/** How long reading something of the agent's may take, and getting the repo. */
const READ_MS = Number(env.CLOUD_JOB_READ_MS ?? 20_000);
const CLONE_MS = 300_000;
/** How long installing the repo's packages may take. */
const INSTALL_MS = 600_000;

/** What the agent's programs are found in: this node's folder, which holds its Claude Code too. */
const agentPath = [join(temp, "bin"), dirname(process.execPath), "/usr/bin", "/bin"].join(":");

type Vars = Record<string, string | undefined>;

/** The command line that runs `command` in `dir` as the agent's user, with `vars` and no others. */
function asAgent(dir: string, command: string[], vars: Vars): [string, string[]] {
  const all = { PATH: agentPath, HOME: home, LANG: "C.UTF-8", ...vars };
  const set = Object.entries(all).map(([name, value]) => `${name}=${value}`);
  const inDir = [TOOLS.sh, "-c", 'cd "$1" && shift && exec "$@"', "sh", dir, ...command];
  const line = ["-i", ...set, ...inDir];
  return user ? [TOOLS.sudo, ["-n", "-u", user, "--", TOOLS.env, ...line]] : [TOOLS.env, line];
}

/** The programs started here that haven't ended, each with its end. */
const going = new Map<ChildProcess, Promise<void>>();
/** Set once this process is about to end: nothing more is started or handed back. */
let ending = false;

/** Starts it at the head of a process group of its own, with none of this process's environment. */
function start(dir: string, command: string[], vars: Vars = {}) {
  if (ending) throw new Unread("the job is ending");
  const started = spawn(...asAgent(dir, command, vars), { cwd: "/", env: {}, detached: true });
  const over = new Promise<void>((resolve) =>
    started.once("error", () => resolve()).once("exit", () => resolve()),
  );
  going.set(started, over);
  void over.then(() => going.delete(started));
  return started;
}

/** Leaves nothing of what was started here running, as this process ends in the middle of it. */
async function endAll(): Promise<void> {
  ending = true;
  const all = [...going].map(([one, over]) => killGroup(one).then(() => over));
  await Promise.all(all);
}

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
const whyNot = (error: unknown) =>
  error instanceof Unread ? error.message : "it isn't well formed";

interface Limits {
  input?: string | Buffer;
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
const git = (args: string[], limits?: Limits, dir = repo, vars: Vars = {}) =>
  run(dir, [TOOLS.git, ...SAFE, ...args], limits, { ...hardened({}), ...vars });
/** Its output, trimmed. */
const said = async (...ran: Parameters<typeof git>) => (await git(...ran)).toString().trim();

/** The last bytes of a stream, `most` of them. */
class Tail {
  readonly #most: number;
  #chunks: Buffer[] = [];
  #size = 0;

  constructor(most: number) {
    this.#most = most;
  }

  add(chunk: Buffer): void {
    this.#chunks.push(chunk);
    this.#size += chunk.length;
    while (this.#size - (this.#chunks[0]?.length ?? 0) >= this.#most) {
      this.#size -= this.#chunks.shift()?.length ?? 0;
    }
  }

  text(): string {
    return lastBytes(Buffer.concat(this.#chunks), this.#most);
  }
}

/** The most kept of what the agent said on stderr. */
const COMPLAINTS = 64 * 1024;

/** What the agent printed, its last CONVERSATION_BYTES. */
class Conversation {
  #events = new Tail(CONVERSATION_BYTES);
  #complaints = new Tail(COMPLAINTS);
  /** Bytes ever added, so a save can tell whether there are more. */
  total = 0;

  add(from: "stdout" | "stderr", chunk: Buffer): void {
    this.total += chunk.length;
    (from === "stdout" ? this.#events : this.#complaints).add(chunk);
  }

  clear(): void {
    this.#events = new Tail(CONVERSATION_BYTES);
    this.#complaints = new Tail(COMPLAINTS);
  }

  /** What it printed on stdout alone: Claude Code's events. */
  events(): string {
    return this.#events.text();
  }

  /** All of it, what it said on stderr first and marked as in a local run's log: none of it is an event. */
  text(): string {
    const lines = this.#complaints.text().split("\n").filter(Boolean);
    const complaints = lines.map((line) => `stderr: ${line}\n`).join("");
    return lastBytes(Buffer.from(`${complaints}${this.events()}`), CONVERSATION_BYTES);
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

/** A file of the agent's, read as the agent, not through a link; null when there is none. */
async function asked(path: string, most: number): Promise<string | null> {
  const read = `if [ -L "$1" ]; then exit ${NOT_A_FILE}; elif [ -f "$1" ]; then printf y; cat "$1"
    elif [ -e "$1" ]; then exit ${NOT_A_FILE}; fi`;
  const got = await run(home, [TOOLS.sh, "-c", read, "sh", path], { most: most + 1 });
  return got.length ? got.subarray(1).toString() : null;
}

/** The file of the agent's conversation, zipped, in base64; null when there is none, or it is too long. */
async function transcript(): Promise<string | null> {
  const find = `for file in "$1"/.claude/projects/*/"$2".jsonl; do
    if [ -f "$file" ] && [ ! -L "$file" ]; then cat "$file"; break; fi; done`;
  const got = await run(home, [TOOLS.sh, "-c", find, "sh", home, session], { most: MOST_BYTES });
  const zipped = await promisify(gzip)(got);
  return got.length && zipped.length <= TRANSCRIPT_BYTES ? zipped.toString("base64") : null;
}

/**
 * Prints what is in an evidence folder, as JSON: each file by its path in it, in base64. Only of proofs
 * that are done, only ordinary files and small ones, until there is no room for the next. Run as the agent.
 */
const READ_EVIDENCE = `const { lstatSync, readdirSync, readFileSync } = require("node:fs");
const [dir, most] = [process.argv[1], Number(process.argv[2])];
const names = (path) => { try { return lstatSync(path).isDirectory() ? readdirSync(path).sort() : []; } catch { return []; } };
const files = {};
let [size, left] = [0, 0];
for (const name of names(dir)) {
  const all = names(dir + "/" + name);
  if (!all.includes("proof.json")) continue;
  for (const file of ["proof.json", ...all.filter((one) => one !== "proof.json")]) {
    const info = lstatSync(dir + "/" + name + "/" + file);
    if (!info.isFile()) continue;
    const text = info.size > most ? "" : readFileSync(dir + "/" + name + "/" + file).toString("base64");
    if (info.size > most || size + text.length > most) { left += 1; continue; }
    size += text.length;
    files[name + "/" + file] = text;
  }
}
process.stdout.write(JSON.stringify({ files, left }));`;

/** What the agent has shown so far (evidence.ts); null for nothing. */
async function evidence(): Promise<CloudEvidence | null> {
  const command = [process.execPath, "-e", READ_EVIDENCE, evidenceDir(log), `${EVIDENCE_BYTES}`];
  try {
    const got = await run(home, command, { most: EVIDENCE_BYTES + 1024 * 1024 });
    const { files, left } = JSON.parse(got.toString()) as { files: object; left: number };
    const known = Object.entries(files).filter(([path]) => isShownPath(path));
    if (!known.length && !left) return null;
    const note = left ? `${left} files it showed were too large to bring back.` : null;
    return { files: Object.fromEntries(known), note };
  } catch (error) {
    return { files: {}, note: `What it showed couldn't be read: ${whyNot(error)}.` };
  }
}

/**
 * Prints the small pull requests in a folder, as JSON: each file's text by its number, lowest first, and ""
 * for one that is no ordinary small file. Run as the agent.
 */
const READ_PIECES = `const { lstatSync, readdirSync, readFileSync } = require("node:fs");
const [dir, most, size] = [process.argv[1], Number(process.argv[2]), Number(process.argv[3])];
const names = () => { try { return lstatSync(dir).isDirectory() ? readdirSync(dir) : []; } catch { return []; } };
const numbers = names().flatMap((name) => Number(/^([1-9]\\d?)\\.json$/.exec(name)?.[1]) || []);
const read = (n) => {
  const info = lstatSync(dir + "/" + n + ".json");
  const text = info.isFile() && info.size <= size ? readFileSync(dir + "/" + n + ".json", "utf8") : "";
  return Buffer.byteLength(text) <= size ? text : "";
};
const all = numbers.sort((a, b) => a - b).slice(0, most).map((n) => [n, read(n)]);
process.stdout.write(JSON.stringify(Object.fromEntries(all)));`;

/** The small pull requests the agent has handed in so far; null for none. */
async function pieces(): Promise<Record<string, string> | null> {
  const limits = [`${MOST_PIECES}`, `${PR_LIMITS.body}`];
  const command = [process.execPath, "-e", READ_PIECES, piecesDir(log), ...limits];
  const got = JSON.parse((await run(home, command, { most: MOST_BYTES })).toString()) as object;
  return Object.keys(got).length ? (got as Record<string, string>) : null;
}

type End = Partial<Pick<CloudResult, "finished" | "exit" | "problem" | "outOfTime">>;

/** This run, as its sealed file names it. */
const identity = (request: string): RunIdentity => ({
  run: Number(need("GITHUB_RUN_ID")),
  attempt: Number(need("GITHUB_RUN_ATTEMPT")),
  request,
});

/** Puts a file in place. Renamed there, so it is always a whole one, however this process ends. */
async function place(file: string, text: string): Promise<void> {
  if (ending) return; // the last save stands
  await writeFile(`${file}.new`, text);
  await rename(`${file}.new`, file);
}

const handBack = (sealed: string, { attempt }: RunIdentity) =>
  place(join(out, resultName(attempt)), sealed);

/** The run's sealed file: what it holds so far, and how it is written. */
class Work {
  readonly #request: CloudRequest;
  readonly #from: RunIdentity;
  readonly conversation = new Conversation();
  /** Whether it goes on with the conversation it was sent, once it is started. */
  resumed = false;
  /** The commits last read whole: what a save that can't read them now falls back to. */
  #commits: { tip: string; pack: string; rest: string };
  /** The tree of what was uncommitted then, to tell a change. */
  #tree = "";
  /** The commit that index began from. */
  #indexed = "";
  /** The conversation's file as last read, and how much was printed then. */
  #transcript: { text: string | null; printed: number } = { text: null, printed: -1 };
  /** The small pull requests as the last save read them: one that still is that isn't being written any more. */
  #parts: Record<string, string> = {};
  /** The whole ones the step that sends the work was told of. */
  #told = "{}";
  /** How many saves there are. */
  #count = 0;
  #saved = "";
  #queue: Promise<void> = Promise.resolve();

  constructor(request: CloudRequest) {
    this.#request = request;
    this.#commits = { tip: request.base, pack: "", rest: request.base };
    this.#from = identity(request.request_id);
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
    const restProblem = await this.#readRest().then(
      () => null,
      (error) => (error as Unread).message,
    );
    const files = prFiles(log);
    const title = await or("its PR's title", asked(files.title, PR_LIMITS.title), null);
    const body = await or("its PR's body", asked(files.body, PR_LIMITS.body), null);
    const words = (what: string, path: string) => or(what, asked(path, PR_LIMITS.body), null);
    const ticketProblem = await words("why its ticket can't be done", saidFiles(log).problem);
    const drafts = await words("the other problems it listed", saidFiles(log).drafts);
    const taste = await words("the questions it left", saidFiles(log).taste);
    const questions = await words("what it asks the user", questionsFile(log));
    const skill = await words("its edit of the skill", skillEditFile(log));
    const looked = await words("what it found", lookFile(log));
    const plan = await words("its plan", planFile(log));
    // Nothing wrong with these makes the run a failure: a dispute is one, as is a change called trivial, and the engine says why there is no log.
    const unread = "(it couldn't be read)";
    const disputed = await asked(saidFiles(log).disputed, PR_LIMITS.body).catch(() => unread);
    const trivial = await asked(saidFiles(log).trivial, PR_LIMITS.body).catch(() => unread);
    const decisions = await asked(decisionsFile(log), DECISIONS_LIMIT).catch(() => unread);
    const problem = problems.join("; ") || null;
    const { base, branch } = this.#request;
    const rest = { finished: false, exit: null, ...end, problem, base, branch, title, body };
    const parts = await or("its small pull requests", pieces(), null);
    const whole = Object.entries(parts ?? {}).filter(([n, text]) => this.#parts[n] === text);
    this.#parts = parts ?? {};
    const said = {
      ...{
        ticketProblem,
        drafts,
        taste,
        questions,
        disputed,
        trivial,
        skill,
        looked,
        plan,
        decisions,
        pieces: parts,
        steady: whole.map(([n]) => Number(n)),
      },
    };
    const more = { restProblem, ...said, resumed: this.resumed };
    const state = JSON.stringify([rest, more, this.#commits.tip, this.#commits.rest, printed]);
    if (state === this.#saved) return;
    const own = await this.#readTranscript(printed);
    const showed = await evidence();
    const agentSaysUsd = costIn(conversation);
    const all = { ...rest, ...more, ...this.#commits, conversation, agentSaysUsd };
    this.#count += 1;
    await this.#write({ ...all, save: this.#count, transcript: own, evidence: showed });
    this.#saved = state;
    const now = JSON.stringify(Object.fromEntries(whole));
    if (now === this.#told) return;
    // After the file that has them, so what is sent at this word has them too.
    await place(sendNowFile(out), `${this.#count}`);
    this.#told = now;
  }

  /**
   * Seals the result and puts it in place: without what it showed when the engine wouldn't take it all,
   * then with its conversation cut until it does.
   */
  async #write(whole: CloudResult): Promise<void> {
    const { public_key } = this.#request;
    let result = whole;
    let sealed = seal(JSON.stringify(result), public_key, this.#from);
    if (sealed.length > RESULT_BYTES && result.evidence) {
      const note = "What it showed had no room beside the rest of its work.";
      result = { ...result, evidence: { files: {}, note } };
      sealed = seal(JSON.stringify(result), public_key, this.#from);
    }
    for (let most = CONVERSATION_BYTES / 2; sealed.length > RESULT_BYTES; most = most >> 1) {
      const conversation = lastBytes(Buffer.from(result.conversation), most);
      sealed = seal(JSON.stringify({ ...result, conversation }), public_key, this.#from);
    }
    await handBack(sealed, this.#from);
  }

  /** Reads the branch's commits into #commits, which stay as they were when it can't. */
  async #readCommits(): Promise<void> {
    const { branch } = this.#request;
    const ref = `refs/heads/${branch}^{commit}`;
    const tip = await said(["rev-parse", "--verify", ref]);
    if (tip === this.#commits.tip) return;
    this.#commits = { tip, pack: await this.#packed(tip), rest: tip };
    this.#tree = "";
  }

  /** A pack of everything `commit` adds to the base, in base64. */
  async #packed(commit: string): Promise<string> {
    const { base, merge } = this.#request;
    const limits = { input: `${commit}\n${addsTo(base, merge)}`, most: PUSH_LIMITS.bytes };
    const pack = await git(["pack-objects", "--revs", "--stdout", "-q"], limits);
    return commit === base ? "" : pack.toString("base64");
  }

  /**
   * Reads what the agent left uncommitted, as a commit on its last: with an index of its own, and
   * without what the repo ignores and what an install makes. The engine saves it for the ticket's next try
   * (saveWork in isolation.ts), past the same checks as any other work. A run that may change nothing leaves none.
   */
  async #readRest(): Promise<void> {
    if (this.#request.look) return;
    const { tip } = this.#commits;
    const own = { ...SAVER, GIT_INDEX_FILE: join(temp, "rest.index") };
    const g = (...args: string[]) => said(args, {}, repo, own);
    if (this.#indexed !== tip) await g("read-tree", tip);
    this.#indexed = tip;
    await g("add", "-A", "--", ".", ...but(await this.#madeByInstall(own)));
    const tree = await g("write-tree");
    if (tree === this.#tree) return;
    const nothing = tip === this.#request.base && tree === begun;
    const same = nothing || tree === (await g("rev-parse", `${tip}^{tree}`));
    const from = [tip, ...(await this.#unmerged(tip))].flatMap((one) => ["-p", one]);
    const rest = same ? tip : await g("commit-tree", tree, ...from, "-m", "Unfinished work");
    const pack = await this.#packed(rest).catch((error) => {
      throw new Unread(`what it hadn't committed was left out: ${(error as Unread).message}`);
    });
    this.#commits = { tip, pack, rest };
    this.#tree = tree;
  }

  /** The folders of packages in the clone that the index `own` has no file in and the repo doesn't ignore. */
  async #madeByInstall(own: Vars): Promise<string[]> {
    const names = (listed: Buffer) => listed.toString().split("\0").filter(Boolean);
    const limits = { most: PUSH_LIMITS.bytes };
    const tracked = new Tracked(
      names(await git(["ls-files", "-z", ...IN_PACKAGES], limits, repo, own)),
    );
    // `find` fails for a folder it may not open, and has found the rest then; git, when nothing is ignored.
    const all = [TOOLS.sh, "-c", '"$@" || :', "sh", TOOLS.find];
    const found = await run(
      repo,
      [...all, ".", ...findPackages(".", tracked), "-prune", "-print0"],
      limits,
    );
    const made = names(found).map((path) => path.replace(/^\.\//, ""));
    // `git add` fails when it is told to leave out one that the repo ignores, and leaves those out anyway.
    const asked = [...all.slice(0, -1), TOOLS.git, ...SAFE, "check-ignore", "-z", "--stdin"];
    const input = made.map((path) => `${path}\0`).join("");
    const ignored = new Set(
      names(await run(repo, asked, { ...limits, input }, { ...hardened({}), ...own })),
    );
    return made.filter((path) => !ignored.has(path));
  }

  /** The commit the work was to merge in, while `tip` hasn't got it: what is uncommitted then ends that. */
  async #unmerged(tip: string): Promise<string[]> {
    const { merge } = this.#request;
    if (!merge) return [];
    const has = await said(["rev-list", "-n1", merge, `^${tip}`]);
    return has ? [merge] : [];
  }

  /** The conversation's file, read again only once the agent has printed more. */
  async #readTranscript(printed: number): Promise<string | null> {
    if (printed !== this.#transcript.printed) {
      const { text } = this.#transcript;
      this.#transcript = { text: await transcript().catch(() => text), printed };
    }
    return this.#transcript.text;
  }
}

/** What GitHub answers this job's own token at `url`. */
const github = (url: string, accept: string) =>
  fetch(url, {
    headers: { accept, ...(token && { authorization: `Bearer ${token}` }) },
    signal: AbortSignal.timeout(CLONE_MS),
  });

/**
 * What the engine left on GitHub for this run (cloud-parcel.ts); null when this job can't open it, which
 * it then hands back instead of any work.
 */
async function parcelOf(inputs: CloudInputs): Promise<Parcel | null> {
  const url = `${need("CLOUD_JOB_PARCELS")}/${inputs.parcel}`;
  const answer = await github(url, "application/vnd.github.raw+json");
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (!answer.ok || bytes.length > PARCEL_BYTES) throw new Error("the parcel can't be had");
  try {
    return unpack(bytes, inputs, jobKey ?? "");
  } catch (error) {
    await handBackWhy(error instanceof OtherKey ? "key" : "words", inputs);
    return null;
  }
}

/** Hands back why this job starts no agent (cloud-result.ts), sealed as a result is. */
async function handBackWhy(
  what: Parameters<typeof unopened>[0],
  { request_id, public_key }: Pick<CloudInputs, "request_id" | "public_key">,
): Promise<void> {
  const from = identity(request_id);
  await handBack(seal(unopened(what), public_key, from), from);
}

/** How often GitHub is asked for the workflow's runs before the job gives up, and how far apart. */
const [LOOKS, LOOK_MS] = [5, Number(env.CLOUD_JOB_LOOK_MS ?? 5000)];

/**
 * Whether an older run has this request too: the engine asked again, not knowing that GitHub had taken
 * its first ask. That one does the work, so this one must not. Throws when GitHub can't say.
 */
async function isTwin(request: string): Promise<boolean> {
  const url = env.CLOUD_JOB_RUNS;
  if (!url) return false; // no engine asks for these runs
  const own = Number(need("GITHUB_RUN_ID"));
  for (let looks = 1; ; looks += 1) {
    try {
      const answer = await github(url, "application/vnd.github+json");
      const { workflow_runs } = (await answer.json()) as {
        workflow_runs: { id: number; display_title: string }[];
      };
      return workflow_runs.some((run) => run.display_title === runTitle(request) && run.id < own);
    } catch (error) {
      if (looks === LOOKS) throw error;
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
  }
}

/** Writes `input` to a file in the agent's home, as the agent. */
const write = (path: string, input: string, mode = "600") =>
  run(home, [TOOLS.sh, "-c", 'cat > "$1" && chmod "$2" "$1"', "sh", path, mode], { input });

/** Writes files, named by their paths, under a folder of the agent's (JSON of them on stdin). */
const WRITE_ALL = `const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
for (const [path, text] of JSON.parse(readFileSync(0, "utf8"))) {
  const to = join(process.argv[1], path);
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
  writeFileSync(to, text, { mode: 0o400 });
}`;

/** Puts these beside what else the agent finds with its playbooks. */
const furnishWith = (files: [path: string, text: string][]) =>
  run(home, [process.execPath, "-e", WRITE_ALL, playbooks], { input: JSON.stringify(files) });

/** The clone's package.json; {} when it has none. */
const packageJson = async () =>
  JSON.parse((await asked(join(repo, "package.json"), 1024 * 1024)) ?? "{}") as {
    packageManager?: string;
    scripts?: Record<string, string>;
  };

/** What a run finds in its clone and beside it: the playbooks, and what the engine sent. */
async function furnish({ conversation, saved }: Partial<Parcel>): Promise<void> {
  await furnishWith([...(await readPlaybooks()), ...(await readTool())]);
  if (conversation) await write(earlier, conversation);
  if (!saved) return;
  const input = Buffer.from(saved.pack, "base64");
  if (input.length) await git(["index-pack", "--stdin", "--strict"], { input, ms: CLONE_MS });
  await git(["update-ref", `refs/tags/${SAVED_TAG}`, saved.commit]);
}

/**
 * Installs the repo's packages as the Mac's engine does (preinstall.ts), but as the
 * agent. Answers what to tell it when they aren't there; "" when they are, or there are none.
 */
async function install(): Promise<string> {
  try {
    const lockfile = await asked(join(repo, "pnpm-lock.yaml"), 16 * 1024 * 1024);
    if (lockfile === null || lockfileRefusal(lockfile)) return ""; // its brief says so
    const vars = { ...preinstallEnv(agentVars(), temp), ISTACK_KEEP_PNPM: "1" };
    await run(repo, ["pnpm", ...INSTALL], { most: 16 * 1024 * 1024, ms: INSTALL_MS }, vars);
    return await electron(vars);
  } catch (error) {
    const why = (error as Unread).message;
    return `\n## Packages\nInstalling the packages failed, so they aren't there: ${why}.\n`;
  }
}

/** Gets Electron, where the repo uses it: its sandbox can't. Answers what to tell the agent if not. */
async function electron(vars: Vars): Promise<string> {
  const get = 'if [ -f "$1" ]; then exec "$2" "$1"; fi';
  const command = [TOOLS.sh, "-c", get, "sh", join(repo, ELECTRON), process.execPath];
  return run(repo, command, { ms: INSTALL_MS }, vars).then(
    () => "",
    () => "\n## The app\nGetting Electron failed, so the app can't be opened in this run.\n",
  );
}

/** The agent's own folders, the clone at the request's base, on its branch, and its program. */
async function prepare({ base, branch, merge }: CloudRequest, agent: string): Promise<string[]> {
  const folders = [
    outbox(log),
    temp,
    ...[...RUN_TEMP_DIRS, "bin", "npm"].map((name) => join(temp, name)),
  ];
  const make = 'umask 077; mkdir "$@"';
  await run(home, [TOOLS.sh, "-c", make, "sh", ...folders, claudeTemp(session)]);
  await write(join(temp, "npmrc"), "");
  // Who its commits are by: no one's own name, since this goes to a public machine.
  const identity = 'name = "iStack cloud worker"\n\temail = "cloud-worker@istack.invalid"';
  await write(join(temp, "gitconfig"), `[user]\n\t${identity}\n`);
  // Anonymous: the repo is public, and the agent gets no login to it.
  await git(["clone", "--quiet", need("CLOUD_JOB_REPO"), repo], { ms: CLONE_MS }, home);
  await git(["switch", "--quiet", "-C", branch, base]);
  await write(join(temp, "npm", "package.json"), "{}");
  const pnpm = pnpmProgram(await packageJson(), join(temp, "npm"));
  await write(join(temp, "bin", "pnpm"), pnpm, "755");
  if (merge) {
    await git(["tag", NEWEST_TAG, merge]);
    const g = (args: string[], vars: Vars) => said(args, { ms: CLONE_MS }, repo, vars);
    begun = await startMerge(g, merge, join(temp, "begun.index"));
  }
  if (!agent.endsWith(".ts")) return [agent];
  const program = join(home, "agent.ts"); // the checkout is out of the agent's reach
  await write(program, await readFile(agent, "utf8"));
  return [process.execPath, program];
}

/** The tree of its files as the merge of a clash was begun (startMerge), for work that settles one. */
let begun: string | undefined;

/** The agent, once it is started, and what it asks the model through. */
let child: ChildProcess | undefined;
let proxy: LoginProxy | undefined;

/**
 * Stops everything the agent started, daemons that left its process group included, and its way to
 * the model, whose connections give this process back open files.
 */
async function stopAgent(andProxy = true): Promise<void> {
  if (andProxy) proxy?.close();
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
  // Put there by the cloud-machine action, as root: what opens a web app for it (engine/src/prove).
  const more = {
    EVIDENCE: evidenceDir(log),
    PATH: agentPath,
    PROVE_BROWSER: "/opt/istack/browser",
  };
  return { ...runEnv(own, temp, repo, session), ...model, ...more };
}

/**
 * What the agent's sandbox refuses, as this machine can enforce it (linuxSandbox). The agent's
 * user looks at what is in its clone: this one may not see into its home.
 */
async function sandboxHere(readOnly: string[]): Promise<Sandbox> {
  const sandbox = sandboxFor(repo, temp, [], readOnly);
  if (process.platform !== "linux") return sandbox;
  const look = 'for path; do if [ -e "$path" ]; then echo "$path"; fi; done';
  const there = await run(repo, [TOOLS.sh, "-c", look, "sh", ...sandbox.denyWrite]);
  const found = there.toString().split("\n");
  return linuxSandbox(sandbox, repo, (path) => found.includes(String(path)));
}

/** Whether Claude Code ended without a word of its own, and not for something outside it. */
function neverSpoke(printed: string, exit: number | null): boolean {
  const events = printed
    .split("\n")
    .map(parseEvent)
    .filter((event) => event !== undefined);
  const spoke = events.some(
    ({ type, message }) => type === "assistant" && message?.id && message.model !== "<synthetic>",
  );
  const result = events.findLast((one) => one.type === "result");
  return !spoke && (exit !== 0 || result?.is_error === true) && !apiFailure(result);
}

/** Starts the agent on `brief`; answers its exit code once nothing of it is left. */
async function runAgent(command: string[], brief: string, saved: Work): Promise<number | null> {
  const started = start(repo, command, agentVars());
  child = started;
  const closed = new Promise((resolve) => started.once("close", resolve));
  const exited = new Promise<number | null>((resolve, reject) =>
    started.once("error", reject).once("exit", resolve),
  );
  started.stdin?.on("error", () => {});
  started.stdin?.end(brief);
  for (const from of ["stdout", "stderr"] as const) {
    started[from]?.on("data", (chunk: Buffer) => saved.conversation.add(from, chunk));
  }
  if (started.pid) console.log("The agent is running.");
  const exit = await exited;
  await stopAgent(false); // what it left running, which could hold its output open
  await closed;
  return exit;
}

/**
 * Runs the agent to its end: on the conversation it was sent, when there is one, and afresh when Claude
 * Code can't go on with that. What it printed until then is dropped: it may quote the conversation.
 */
async function runAll(
  request: CloudRequest,
  parcel: Partial<Parcel>,
  program: string[],
  saved: Work,
): Promise<number | null> {
  const look = request.look === "yes";
  const { model, effort, usd } = request;
  const scripts = scriptsOf(await packageJson());
  await furnishWith(await readCopiesTool({ dir: repo, log }, scripts));
  const sandbox = await sandboxHere([playbooks, ...(look ? [repo] : [])]);
  const command = (resume?: string) => {
    const options = { playbooks, plugin: true, look, resume, usd: Number(usd) };
    return [...program, ...claudeArgs({ model, effort, session, log }, scripts, sandbox, options)];
  };
  const packages = await install();
  saved.resumed = Boolean(parcel.conversation);
  const exit = await runAgent(
    command(saved.resumed ? earlier : undefined),
    `${request.brief}${packages}`,
    saved,
  );
  const { afresh } = parcel;
  if (!saved.resumed || !afresh || !neverSpoke(saved.conversation.events(), exit)) return exit;
  saved.resumed = false;
  saved.conversation.clear();
  await tidy();
  session = randomUUID();
  await run(home, [TOOLS.sh, "-c", 'umask 077; mkdir "$1"', "sh", claudeTemp(session)]);
  return runAgent(command(), `${afresh}${packages}`, saved);
}

/** Runs the agent to its end, or to its time limit, saving as it goes. */
async function work(
  request: CloudRequest,
  parcel: Partial<Parcel>,
  saved: Work,
  agent: string,
): Promise<void> {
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
    await endAll(); // such as a clone still on its way
    console.log(`Stopped. ${kept}`);
    process.exit(130);
  };
  // GitHub's cancel: SIGINT, then SIGTERM 7.5 s later, then SIGKILL 2.5 s after that.
  for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, stop);
  const program = await prepare(request, agent);
  await saved.save(); // so even a run stopped at once leaves a file that says so
  await furnish(parcel);
  proxy = login ? await loginProxy(login, env.CLOUD_JOB_API) : undefined;
  const timer = setInterval(() => saved.save().catch(() => {}), saveMs);
  let late: () => void = () => {};
  const outOfTime = new Promise<"late">((resolve) => {
    late = () => resolve("late");
  });
  const limit = request.minutes && setTimeout(late, Number(request.minutes) * 60_000);
  const end = await Promise.race([runAll(request, parcel, program, saved), outOfTime]).finally(
    () => {
      clearInterval(timer);
      if (limit) clearTimeout(limit);
    },
  );
  if (stopped) return;
  await stopAgent();
  await tidy();
  if (end === "late") await saved.save({ outOfTime: true });
  else await saved.save({ finished: true, exit: end });
  console.log(
    end === "late"
      ? "The agent ran out of time. Its work so far is sealed."
      : "The agent ended. Its work is sealed.",
  );
}

async function main(): Promise<number> {
  const [agent] = process.argv.slice(2);
  if (!agent) throw new Error("no agent given");
  const asked = requestIn(JSON.parse(await readFile(need("GITHUB_EVENT_PATH"), "utf8")));
  if (!asked) {
    console.log("No run was asked for.");
    return 0;
  }
  if (await isTwin(asked.request_id)) {
    console.log("An older run has the same request, so this one ends.");
    return 0;
  }
  await mkdir(out, { recursive: true, mode: 0o700 });
  if (login !== undefined && !/^[\x21-\x7e]+$/.test(login)) {
    await handBackWhy("login", asked);
    console.log("The job couldn't start: its login isn't one line of plain characters.");
    return 1;
  }
  const sent: (Partial<Parcel> & Pick<Parcel, "request">) | null =
    "parcel" in asked ? await parcelOf(asked) : { request: asked };
  if (!sent) {
    console.log("The job can't open what it was sent, so it started no agent.");
    return 1;
  }
  const { request, ...parcel } = sent;
  const saved = new Work(request);
  try {
    await work(request, parcel, saved, agent);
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
