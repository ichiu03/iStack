// One ticket, #7, run by the real Claude Code adapter with real git, and a `claude` on PATH that does
// what the test's shell script says; for how runs end and what is kept of them. GitHub is the runs'
// fake (worker-fake.ts), which a test can make fail. Nothing here is in another process but `claude`.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Attempt, BoardTicket } from "../engine/src/api.ts";
import { approve, waitingOn } from "../engine/src/conductor/approval.ts";
import { readBoard } from "../engine/src/conductor/board.ts";
import { launch } from "../engine/src/conductor/launch.ts";
import { requeue, routeTickets, routingInput } from "../engine/src/conductor/route.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { inStore, openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import { syncTickets } from "../engine/src/conductor/sync.ts";
import type { Gh } from "../engine/src/gh.ts";
import { FAKE_REPO, issue, world } from "./github-fake.ts";
import { DOCS_TICKET, fakeRunGh, REGISTRY, type RunIssue, runWorld } from "./worker-fake.ts";

export const KEY = { repo: FAKE_REPO, number: 7 };

/** Shell that ends a run well, or with the result event given; `$box` is its outbox. */
export const ends = (result: object = { subtype: "success", is_error: false, result: "done" }) =>
  `echo '${JSON.stringify({ type: "result", permission_denials: [], ...result })}'\n`;
/** Shell that never ends: it says so in `$here/hanging`, with its pid, then waits to be stopped. */
export const HANGS = `echo $$ > "$here/hanging"\nexec sleep 1000\n`;
/** Shell that commits everything as the worker. */
export const COMMITS =
  "git add . && git -c user.name=w -c user.email=w@example.com commit -qm 'Its work'\n";
/** Shell that leaves half its work committed and the rest not. */
export const WORK = `echo half > committed.txt\n${COMMITS}echo rest > uncommitted.txt\n`;
/** Shell that ends as a run past its dollar budget, by Claude Code's own count. */
export const OUT_OF_MONEY = `${ends({ subtype: "error_max_budget_usd", is_error: true })}exit 1\n`;
/** Shell that asks for a PR. */
export const ASKS = `echo 'Its title' > "$box/pr-title.txt"\necho 'Its body' > "$box/pr-body.md"\n`;

export async function cantDoWorld() {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  const github = { issue: issue(7, DOCS_TICKET) as RunIssue, fails: async (_args: string[]) => {} };
  const calls: string[][] = [];
  const answer = fakeRunGh(() => world(github.issue), w.prsFile, calls);
  const gh: Gh = async (args) => {
    await github.fails(args);
    return answer(args);
  };
  const timing = { minuteMs: 60_000, tickMs: 20, graceMs: 300, fetchMs: 10_000, scanRetryMs: 1 };
  const mirrorsDir = file("mirrors");
  const isolation = { mirrorsDir, workDir: file("work"), remote: () => w.origin };
  const runner = new Runner({
    ...{ storeFile: file("conductor.db"), registryFile: REGISTRY, settingsFile: file("settings") },
    ...{ ledgerFile: file("ledger.jsonl"), claudeProjects: w.claudeProjects, gh, env: w.env },
    ...{ prices: async () => ({}) as never, isolation, timing, sandbox: true },
  });
  const read = <T>(work: (store: TicketStore) => T) => inStore(file("conductor.db"), work);
  const input = () => routingInput(REGISTRY, file("settings"), runner.agents);
  const attempts = (): Attempt[] => read((s) => s.attempts(KEY.repo, KEY.number));
  /** As `read`, for work that takes a while. */
  const using = async <T>(work: (store: TicketStore) => Promise<T>) => {
    const store = openStore(file("conductor.db"));
    try {
      return await work(store);
    } finally {
      store.close();
    }
  };
  /** The ticket synced and routed, as the window does by itself. */
  const sync = async () => {
    const [routing, now] = [await input(), new Date()];
    await using((s) => syncTickets(s, gh, KEY.repo, now));
    read((s) => routeTickets(s, KEY.repo, routing, now));
  };
  /** Starts the ticket's next run, whose `claude` does `script` in its clone. */
  const start = async (script: string) => {
    const claude = `#!/bin/sh
here='${w.dir}'
cat > "$here/brief.md"
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
${script}`;
    await writeFile(join(w.bin, "claude"), claude, { mode: 0o755 });
    await sync();
    const routing = await input();
    read((s) => {
      const ticket = s.routedTicket(KEY.repo, KEY.number);
      if (!ticket) throw new Error("no ticket");
      approve(s, KEY, waitingOn(s, ticket, routing).version, routing, new Date());
    });
    const places = { workDir: file("work"), runsDir: file("runs") };
    const run = await using((s) => launch(s, KEY, { ...runner.deps, runner, places }));
    if (!run) throw new Error("not launched");
    await runner.start(run.attempt, run.ticket, run.body);
  };
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const mirror = join(mirrorsDir, `${FAKE_REPO}.git`);
  return {
    ...{ w, file, github, calls, runner, timing, read, sync, start, attempts, mirror },
    /** Runs the ticket once, to the end the script comes to, and answers the attempt. */
    async run(script: string) {
      await start(script);
      await runner.idle();
      return attempts().at(-1) as Attempt;
    },
    /** The ticket as the window gets it. */
    async shown(): Promise<BoardTicket> {
      const routing = await input();
      const board = await using((s) => readBoard(s, KEY.repo, routing, REGISTRY, new Date()));
      return board.tickets[0] as BoardTicket;
    },
    failures: () => read((s) => s.failedAttempts(KEY.repo, KEY.number)),
    /** The user has it tried again. */
    requeue: () => read((s) => requeue(s, KEY.repo, KEY.number, new Date())),
    /** git in the engine's mirror. */
    inMirror: (...args: string[]) => git(mirror, ...args),
    /** The files of an attempt's saved work, by `git ls-tree`. */
    saved: (attempt = 1) =>
      git(mirror, "ls-tree", "-r", "--name-only", `refs/istack/saved/7-${attempt}`).split("\n"),
    /** Merges a change of `path` into the default branch on GitHub. */
    merges(path: string, text: string) {
      writeFileSync(join(w.checkout, path), text);
      git(w.checkout, "add", ".");
      const by = ["-c", "user.name=t", "-c", "user.email=t@example.com"]; // CI's git has no user
      git(w.checkout, ...by, "commit", "-qm", `Change ${path}`);
      git(w.checkout, "push", "-q", "origin", "main");
    },
    brief: () => readFile(file("brief.md"), "utf8"),
    async close() {
      await runner.stopAll();
      await runner.idle();
    },
  };
}

export type CantDoWorld = Awaited<ReturnType<typeof cantDoWorld>>;
