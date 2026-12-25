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
import {
  type RoutingInput,
  requeue,
  routeTickets,
  routingInput,
} from "../engine/src/conductor/route.ts";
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
/** Shell that ends as Claude Code does when a limit of its own stops it, as one in the cloud has. */
export const OUT_OF_MONEY = `${ends({ subtype: "error_max_budget_usd", is_error: true })}exit 1\n`;
/** Shell that asks for a PR. */
export const ASKS = `echo 'Its title' > "$box/pr-title.txt"\necho 'Its body' > "$box/pr-body.md"\n`;

/** The store at `file`: opened for `read` alone, or for what takes a while (`using`). */
export function storeAt(file: string) {
  const read = <T>(work: (store: TicketStore) => T) => inStore(file, work);
  const using = async <T>(work: (store: TicketStore) => Promise<T>) => {
    const store = openStore(file);
    try {
      return await work(store);
    } finally {
      store.close();
    }
  };
  return {
    ...{ read, using },
    /** The ticket synced and routed, as the window does by itself. */
    async syncTicket(routing: RoutingInput, gh: Gh, now: Date) {
      await using((store) => syncTickets(store, gh, KEY.repo, now));
      read((store) => routeTickets(store, KEY.repo, routing, now));
    },
    attempts: (): Attempt[] => read((store) => store.attempts(KEY.repo, KEY.number)),
    /** The user's yes to what the ticket waits with, and nothing for one that goes on by itself. */
    sayYes: (routing: RoutingInput, now: Date, start = false) =>
      read((store) => {
        const ticket = store.routedTicket(KEY.repo, KEY.number);
        if (!ticket) throw new Error("no ticket");
        if (ticket.state === "approved") return;
        approve(store, KEY, waitingOn(store, ticket, routing).version, routing, now, start);
      }),
    /** The user has it tried again. */
    tryAgain: (now: Date) => read((store) => requeue(store, KEY.repo, KEY.number, now)),
    /** What the window gets. */
    board: (routing: RoutingInput, now: Date) =>
      using((store) => readBoard(store, KEY.repo, routing, REGISTRY, now)),
    /** The ticket as the window gets it. */
    async ticketShown(routing: RoutingInput, now: Date): Promise<BoardTicket> {
      return (await this.board(routing, now)).tickets[0] as BoardTicket;
    },
  };
}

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
  const store = storeAt(file("conductor.db"));
  const { read, using, attempts } = store;
  const input = () => routingInput(REGISTRY, file("settings"), runner.agents);
  const sync = async () => store.syncTicket(await input(), gh, new Date());
  /**
   * Starts the ticket's next run, whose `claude` does `script` in its clone: the user says yes to it,
   * but for one that goes on by itself.
   */
  const start = async (script: string) => {
    const claude = `#!/bin/sh
here='${w.dir}'
cat > "$here/brief.md"
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
${script}`;
    await writeFile(join(w.bin, "claude"), claude, { mode: 0o755 });
    await sync();
    store.sayYes(await input(), new Date());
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
    shown: async () => store.ticketShown(await input(), new Date()),
    failures: () => read((s) => s.failedAttempts(KEY.repo, KEY.number)),
    /** The user has it tried again. */
    requeue: () => store.tryAgain(new Date()),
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
