// A ticket, #7, whose real engine (engine/src/main.ts) a test kills at a moment it picks, with the agent or
// without: real git, a pretend GitHub, and a pretend Claude (fake-resuming-claude.ts) that first does what
// the run's shell script says in its clone. A second engine then goes on. Nothing here touches ~/.istack.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Attempt } from "../engine/src/api.ts";
import { approve, waitingOn } from "../engine/src/conductor/approval.ts";
import { routeTickets, routingInput } from "../engine/src/conductor/route.ts";
import { inStore, openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import { syncTickets } from "../engine/src/conductor/sync.ts";
import { readRepo } from "../engine/src/registry.ts";
import { isAlive } from "./alive.ts";
import { type Act, MARKER } from "./fake-resuming-claude.ts";
import { issue, world, writeWorld } from "./github-fake.ts";
import { engineHealth, freePort } from "./helpers.ts";
import {
  DOCS_TICKET,
  engineEnv,
  fakeRunGh,
  fakeRunGhBin,
  REGISTRY,
  runWorld,
} from "./worker-fake.ts";

const MAIN = join(import.meta.dirname, "..", "engine", "src", "main.ts");
const TICKET = 7;

/** One of a ticket's runs: the shell it does in its clone, and what the pretend Claude does after it. */
export interface Turn {
  does: string;
  act: Act;
}

/** Everything a run's clone holds that the next run is to have: commits, and files with their bytes and modes. */
export function cloneState(dir: string) {
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trimEnd();
  return {
    commits: git("log", "--format=%H %s"),
    status: git("status", "--porcelain", "--untracked-files=all"),
    files: filesIn(dir),
  };
}

/** What is at a path: a link and where it leads, or a file, whether it can be run, and its bytes. */
function whatIs(path: string): string {
  const info = lstatSync(path);
  if (info.isSymbolicLink()) return `link ${readlinkSync(path)}`;
  return `${info.mode & 0o100 ? "runs" : "file"} ${readFileSync(path).toString("base64")}`;
}

/** Every path under `dir` but git's own, with what it is. */
export function filesIn(dir: string, at = ""): Record<string, string> {
  const names = readdirSync(join(dir, at)).filter((name) => name !== ".git");
  const all = names.toSorted().map((name) => join(at, name));
  return Object.assign(
    {},
    ...all.map((path) =>
      lstatSync(join(dir, path)).isDirectory()
        ? filesIn(dir, path)
        : { [path]: whatIs(join(dir, path)) },
    ),
  );
}

export async function killedWorld(...turns: Turn[]) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  const repo = await readRepo(REGISTRY);
  const ticket = issue(TICKET, DOCS_TICKET);
  await writeWorld(file("world.json"), ticket);
  await fakeRunGhBin(w.bin, file("world.json"), w.prsFile, repo);
  await writeFile(file("acts.json"), JSON.stringify(turns.map((turn) => turn.act)));
  await writeFile(file("calls.jsonl"), "");
  await mkdir(file("turns"));
  for (const [i, turn] of turns.entries()) await writeFile(file(`turns/${i}`), turn.does);
  const claude = join(import.meta.dirname, "fake-resuming-claude.ts");
  await writeFile(
    join(w.bin, "claude"),
    `#!/bin/sh
turn=$(($(wc -l < '${file("calls.jsonl")}')))
echo $$ >> '${file("pids.txt")}'
sh '${file("turns")}'/$turn >/dev/null 2>&1 </dev/null
export FAKE_PLAN='${file("acts.json")}' FAKE_CALLS='${file("calls.jsonl")}'
exec '${process.execPath}' '${claude}' "$@"
`,
    { mode: 0o755 },
  );
  // git, which kills the engine that called it once the call that \`kill-after\` describes has done its work.
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  await writeFile(
    join(w.bin, "git"),
    `#!/bin/sh
'${real}' "$@"
code=$?
if [ -s '${file("kill-after")}' ] && printf '%s' "$*" | grep -q -- "$(cat '${file("kill-after")}')"; then
  rm '${file("kill-after")}'
  kill -KILL $PPID
fi
exit $code
`,
    { mode: 0o755 },
  );

  const first = await freePort();
  const env = engineEnv(w, first);
  const store = env.ISTACK_DB as string;
  const read = <T>(work: (store: TicketStore) => T) => inStore(store, work);
  const engines: ChildProcess[] = [];
  const attempts = (): Attempt[] => read((s) => s.attempts(repo, TICKET));
  const mirror = file(`mirrors/${repo}.git`);

  /** The user's one yes, which the engines then act on by themselves. */
  const sayYes = async () => {
    const gh = fakeRunGh(() => world(ticket), w.prsFile, [], repo);
    const routing = await routingInput(REGISTRY, env.ISTACK_SETTINGS as string, ["claude-code"]);
    const now = new Date();
    const open = openStore(store);
    try {
      await syncTickets(open, gh, repo, now);
      routeTickets(open, repo, routing, now);
      const routed = open.routedTicket(repo, TICKET);
      if (!routed) throw new Error("no ticket");
      const { version } = waitingOn(open, routed, routing);
      approve(open, { repo, number: TICKET }, version, routing, now, true);
    } finally {
      open.close();
    }
  };
  await sayYes();

  return {
    ...{ w, file, repo, read, attempts, mirror, sayYes },
    /** Starts an engine, on a port of its own if another is to run beside it. */
    async engine(port = first): Promise<ChildProcess> {
      const own = { ...env, ISTACK_ENGINE_PORT: String(port) };
      const engine = spawn(process.execPath, [MAIN], { env: own, stdio: "ignore" });
      engines.push(engine);
      const until = Date.now() + 15_000;
      while ((await engineHealth(port))?.pid !== engine.pid) {
        if (Date.now() > until) throw new Error("the engine didn't start");
        await new Promise((done) => setTimeout(done, 50));
      }
      return engine;
    },
    /** Kills an engine, with no chance to clean up. */
    async kill(engine: ChildProcess): Promise<void> {
      const gone = engine.exitCode === null && engine.signalCode === null;
      const exit = new Promise((done) => (gone ? engine.once("exit", done) : done(null)));
      engine.kill("SIGKILL");
      await exit;
    },
    /** Has the engine killed right after git does what this pattern describes. */
    killAfter: (pattern: string) => writeFile(file("kill-after"), pattern),
    killed: () => !existsSync(file("kill-after")),
    /**
     * Whether the run's agent, the ticket's `nth`, has done its script and said its first words, which its
     * conversation then has.
     */
    works(attempt: number, nth = attempt): boolean {
      const its = attempts()[attempt - 1];
      if (!its) return false;
      const folder = join(w.claudeProjects, its.worktree.replace(/[^\w]/g, "-"));
      const said = join(folder, `${its.session}.jsonl`);
      return existsSync(said) && readFileSync(said, "utf8").split(MARKER).length > nth;
    },
    /** What the attempt's clone holds now. */
    state: (attempt: number) => cloneState((attempts()[attempt - 1] as Attempt).worktree),
    calls: () =>
      readFileSync(file("calls.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { args: string[]; brief: string; before: string }),
    log: (attempt: number) => readFileSync((attempts()[attempt - 1] as Attempt).log, "utf8"),
    /** The agent of the last run, and anything it started. */
    async killAgent(): Promise<void> {
      for (const pid of await w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
    },
    inMirror: (...args: string[]) =>
      execFileSync(real, ["-C", mirror, ...args], { encoding: "utf8" }).trim(),
    async close(): Promise<void> {
      for (const engine of engines) engine.kill("SIGKILL");
      await this.killAgent();
    },
  };
}

export type KilledWorld = Awaited<ReturnType<typeof killedWorld>>;
