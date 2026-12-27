// One ticket, #7, and one agent on it to the end: the real Claude Code adapter with real git, a `claude`
// on PATH that goes on with conversations (fake-resuming-claude.ts), and the watch that starts what is
// due, over a clock the test moves. Nothing polls by itself, and nothing here touches ~/.istack or ~/.claude.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { routingInput } from "../engine/src/conductor/route.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import type { Gh } from "../engine/src/gh.ts";
import { loadPrices } from "../engine/src/ledger/prices.ts";
import { KEY, storeAt } from "./cant-do-world.ts";
import type { Act, Change } from "./fake-resuming-claude.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { ReviewGithub } from "./review-world.ts";
import { REGISTRY, runWorld } from "./worker-fake.ts";

const PRICES = join(import.meta.dirname, "..", ".istack", "prices.yaml");

/** A call of the fake claude: what it was given, and the conversation it went on with. */
export interface Call {
  args: string[];
  act: Act;
  brief: string;
  cwd: string;
  before: string;
}

/** Every file under `dir`, but in a folder called one of `without`. */
export function filesUnder(dir: string, without: string[]): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (!statSync(path).isDirectory()) return [path];
    return without.includes(name) ? [] : filesUnder(path, without);
  });
}

/** Runs `text` on the store at `path`, past the engine. */
export function sqlOn(path: string, text: string): void {
  const db = new DatabaseSync(path);
  db.exec(text);
  db.close();
}

/** Gives the repo `to` what `tables` have of `from`, by the same numbers. */
export function copyRows(path: string, tables: string[], from: string, to: string): void {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = OFF");
  for (const name of tables) {
    const columns = db.prepare(`SELECT name FROM pragma_table_info('${name}')`).all();
    const names = columns.map((one) => `"${one.name}"`);
    const values = names.map((one) => (one === '"repo"' ? `'${to}'` : one));
    db.exec(`INSERT INTO ${name} (${names}) SELECT ${values} FROM ${name} WHERE repo = '${from}'`);
  }
  db.close();
}

/**
 * The ticket's run `attempt` as an engine that died in it left it: going on, or with its end recorded
 * (`ended`) but its ticket not moved on.
 */
export function asLeftByADeadEngine(path: string, attempt: number, ended = false): void {
  const open = ended ? "" : "ended_at = NULL, outcome = 'running', reason = NULL, pr = NULL,";
  sqlOn(
    path,
    `UPDATE attempts SET ${open} owner_pid = ${2 ** 30}, owner_started = 'long ago'
      WHERE attempt = ${attempt};
    UPDATE yeses SET waits = NULL;
    UPDATE tickets SET state = 'running'`,
  );
}

/**
 * An engine that dies as it asks GitHub for a new text of the pull request, its run's commit there already:
 * `gh` is its own. Once `dead` resolves the next engine may take over; `gone` lets go of what still waits.
 */
export function diesAtTheText(path: string, gh: Gh) {
  const [asked, over] = [Promise.withResolvers<void>(), Promise.withResolvers<string>()];
  const dying: Gh = (args, signal) => {
    if (args[0] !== "pr" || args[1] !== "edit") return gh(args, signal);
    asked.resolve();
    return over.promise;
  };
  const dead = asked.promise.then(() =>
    sqlOn(
      path,
      `UPDATE attempts SET owner_pid = ${2 ** 30}, owner_started = 'long ago' WHERE ended_at IS NULL`,
    ),
  );
  return { gh: dying, dead, gone: () => over.reject(new Error("its engine is gone")) };
}

export async function oneOwnerWorld(...plan: (Act | Change)[]) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  await writeFile(file("plan.json"), JSON.stringify(plan));
  const script = join(import.meta.dirname, "fake-resuming-claude.ts");
  const own = `FAKE_PLAN='${file("plan.json")}' FAKE_CALLS='${file("calls.jsonl")}'`;
  const shim = `#!/bin/sh\n${own} exec '${process.execPath}' '${script}' "$@"\n`;
  await writeFile(join(w.bin, "claude"), shim, { mode: 0o755 });
  const github = new ReviewGithub(w.origin, w.prsFile);
  const { gh, calls } = github;
  const clock = { now: new Date(2026, 11, 21, 12) };
  const store = storeAt(file("conductor.db"));
  const { read, attempts } = store;
  /** An engine on the store: a runner, and its watch of starts; `minuteMs`: how long a minute of quiet takes. */
  const newEngine = (minuteMs = 60_000) => {
    const runner = new Runner({
      ...{ storeFile: file("conductor.db"), registryFile: REGISTRY, gh, env: w.env },
      ...{ settingsFile: file("settings"), ledgerFile: file("ledger.jsonl"), sandbox: true },
      ...{ claudeProjects: w.claudeProjects, prices: () => loadPrices(PRICES) },
      isolation: { mirrorsDir: file("mirrors"), workDir: file("work"), remote: () => w.origin },
      timing: { minuteMs, tickMs: 20, graceMs: 300, fetchMs: 10_000, scanRetryMs: 1 },
      now: () => clock.now,
    });
    const places = { workDir: file("work"), runsDir: file("runs") };
    return { runner, starts: new Starts({ runner, places, repo: FAKE_REPO }) };
  };
  const engine = newEngine();
  const input = () => routingInput(REGISTRY, file("settings"), engine.runner.agents);
  const sync = async () => store.syncTicket(await input(), gh, clock.now);
  const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  /** git in the checkout, as someone else. */
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", w.checkout, ...who, ...args], { encoding: "utf8" }).trim();
  await sync();

  return {
    ...{ w, file, github, clock, read, sync, newEngine, ghCalls: calls, git },
    ...{ runner: engine.runner, starts: engine.starts },
    /** The user's one press. */
    approve: async () => store.sayYes(await input(), clock.now, true),
    /** What is due a while later, each run to its end: `times` looks at the starts. */
    async go(times = 1) {
      for (let i = 0; i < times; i++) {
        clock.now = new Date(clock.now.getTime() + 60_000);
        await engine.starts.poll();
        await engine.starts.idle();
        await engine.runner.idle();
      }
    },
    pass(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    requeue: () => store.tryAgain(clock.now),
    attempts,
    state: () => read((s) => s.ticket(KEY.repo, KEY.number)?.state),
    calls: async (): Promise<Call[]> =>
      (await readFile(file("calls.jsonl"), "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    log: (attempt: number) => readFile(file(`runs/${KEY.repo}/issue-7-${attempt}.log`), "utf8"),
    shown: async () => store.ticketShown(await input(), clock.now),
    board: async () => store.board(await input(), clock.now),
    ledger: () =>
      readFileSync(file("ledger.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    /** Merges a change of `path` into the default branch on GitHub. */
    async merges(path: string, title: string) {
      await writeFile(join(w.checkout, path), "changed\n");
      git("add", ".");
      git("commit", "-qm", title);
      git("push", "-q", "origin", "main");
    },
    /** The ticket's kept conversations; none before its first run has got that far. */
    conversations: () =>
      existsSync(file("conversations")) ? filesUnder(file("conversations"), []) : [],
    async close() {
      await engine.runner.stopAll();
      await engine.runner.idle();
      await engine.starts.stop();
    },
  };
}

/** That world, with the user's one yes given. */
export async function approvedWorld(...plan: (Act | Change)[]) {
  const w = await oneOwnerWorld(...plan);
  await w.approve();
  return w;
}

export type OneOwnerWorld = Awaited<ReturnType<typeof oneOwnerWorld>>;
