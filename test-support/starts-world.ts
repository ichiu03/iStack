// Approvals that start the work, in tests: an engine over a temp store with a clock the test moves, a
// worker that runs until the test ends it, and a GitHub the test can hold up or break. Nothing polls
// by itself: a test asks for each look (`poll`), so it needs no real time.
import { mkdtemp, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { type Board, type BoardTicket, ROUTES, UNDO_MS } from "../engine/src/api.ts";
import { AutopilotWatch } from "../engine/src/conductor/autopilot-watch.ts";
import { Awake } from "../engine/src/conductor/awake.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import { openStore, type TicketStore } from "../engine/src/conductor/store.ts";
import type { WorkerAdapter, WorkerContext, WorkerRun } from "../engine/src/conductor/worker.ts";
import type { Gh } from "../engine/src/gh.ts";
import { startEngine } from "../engine/src/server.ts";
import { fakeCaffeinate } from "./caffeinate-fake.ts";
import { FAKE_REPO, issue, world } from "./github-fake.ts";
import { DOCS_TICKET, fakeRunGh, REGISTRY, type RunIssue } from "./worker-fake.ts";

/** One run the fake worker was given, and how the test ends it. */
interface GivenRun {
  context: WorkerContext;
  end(failure?: string): void;
}

const TOKENS = { input: 1, output: 1, cache_read: 0, cache_write_5m: 0, cache_write_1h: 0 };

/** A Claude Code adapter that runs nothing: each run goes on until the test, or a stop, ends it. */
function heldAdapter(runs: GivenRun[]): WorkerAdapter {
  return {
    agent: "claude-code",
    run(context) {
      let failure: string | undefined;
      let finish = () => {};
      const ended = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const end = (why?: string) => {
        failure = why;
        finish();
      };
      return {
        async start() {
          runs.push({ context, end });
          return { ended };
        },
        async recover() {},
        stop: async () => finish(),
        kill() {},
        async settle() {},
        outcome: () => ({ denied: [], ...(failure && { failure }) }),
        pr: async (opened) => (opened ? 100 + context.attempt.number : null),
        discard: async () => null,
        usage: async () => ({
          ...{ models: ["fake-1"], effort: [], tokens: TOKENS, sessions: [] },
          usd: 1,
        }),
      };
    },
  };
}

/** Each run of `runner` from now on is the one it would be, but for what `over` changes of it. */
export function runsWith({ deps }: Runner, over: Partial<WorkerRun>) {
  const [held] = deps.adapters ?? [];
  if (!held) throw new Error("no adapter");
  const run: typeof held.run = (context) => ({ ...held.run(context), ...over });
  Object.assign(deps, { adapters: [{ ...held, run }] });
}

/** What `work` makes of the store at `path`, opened for it alone. */
export function storeAt<T>(path: string, work: (store: TicketStore) => T): T {
  const store = openStore(path);
  try {
    return work(store);
  } finally {
    store.close();
  }
}

/** An engine on the issues given, synced and routed, at noon. */
export async function startsWorld(...issues: RunIssue[]) {
  const dir = await mkdtemp(join(tmpdir(), "istack-starts-"));
  const file = (name: string) => join(dir, name);
  await writeFile(file("prs.json"), "{}");
  const github = { issues, before: async (_args: string[]) => {} };
  const answer = fakeRunGh(() => world(...github.issues), file("prs.json"));
  const gh: Gh = async (args) => {
    await github.before(args);
    return answer(args);
  };
  const clock = { now: new Date(2026, 11, 21, 12) };
  const runs: GivenRun[] = [];
  const shared = {
    ...{ registryFile: REGISTRY, settingsFile: file("settings") },
    ...{ ledgerFile: file("ledger.jsonl"), gh },
  };
  const places = { workDir: file("work"), runsDir: file("runs") };
  const newRunner = () =>
    new Runner({
      ...shared,
      ...{ adapters: [heldAdapter(runs)], storeFile: file("conductor.db") },
      ...{ claudeProjects: file("none"), prices: async () => ({}) as never, env: {} },
      isolation: { mirrorsDir: file("mirrors"), workDir: file("work") },
      ...{ sandbox: true, now: () => clock.now },
      timing: { minuteMs: 60_000, tickMs: 60_000, graceMs: 100 },
    });
  const caffeinate = await fakeCaffeinate(file("bin"));
  /** What an engine start makes: a runner and the watches of starts and of autopilot, on the same store. */
  const newEngine = () => {
    const runner = newRunner();
    const awake = new Awake({ env: {}, command: caffeinate.command });
    return {
      runner,
      starts: new Starts({ runner, places, repo: FAKE_REPO }),
      night: new AutopilotWatch({ runner, repo: FAKE_REPO, awake }),
    };
  };
  const engine = newEngine();
  const server = await startEngine({
    ...shared,
    ...{ port: 0, ticketsFile: file("conductor.db"), repo: FAKE_REPO, build: "test" },
    dispatch: { runner: engine.runner, places },
    autopilot: engine.night,
  });
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  const send = async (method: string, path: string, body: object) => {
    const headers = { "content-type": "application/json" };
    const res = await fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  const post = (path: string, body: object = {}) => send("POST", path, body);
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`)).json()) as T;
  const board = () => get<Board>(ROUTES.conductorBoard);
  const shown = async (number: number) =>
    (await board()).tickets.find((one) => one.number === number) as BoardTicket;
  const inStore = <T>(work: (store: TicketStore) => T) => storeAt(file("conductor.db"), work);
  const state = (number: number) => inStore((store) => store.ticket(FAKE_REPO, number)?.state);
  /** Syncs and routes, as the window does by itself. */
  const sync = async () => {
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
  };
  await sync();

  return {
    ...{ file, github, clock, runs, send, post, get, board, shown, inStore, sync, newEngine },
    ...{ port, starts: engine.starts, night: engine.night, caffeinate },
    runner: engine.runner,
    /** Moves the clock on. */
    pass(ms: number) {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    /** One look at the starts that are due, with each run it starts under way. */
    async poll(starts = engine.starts) {
      await starts.poll();
      await starts.idle();
    },
    /** The user's one press: approves a ticket as the board shows it, and starts its work. */
    async approve(number: number, extra: object = { start: true }) {
      const version = (await shown(number)).waiting?.version;
      return post(ROUTES.conductorApprove, { repo: FAKE_REPO, number, version, ...extra });
    },
    /** That press, and the run it starts once its undo time is over. */
    async start(number: number) {
      const { status } = await this.approve(number);
      this.pass(UNDO_MS);
      await this.poll();
      if (state(number) !== "running") throw new Error(`#${number} didn't start: ${status}`);
    },
    unapprove: (number: number) => post(ROUTES.conductorUnapprove, { repo: FAKE_REPO, number }),
    /** The Run button. */
    run: (number: number) => post(ROUTES.conductorDispatch, { repo: FAKE_REPO, number }),
    /** Ends a ticket's run, and waits until the engine has recorded it. */
    async end(number: number, failure?: string) {
      runs.findLast(({ context }) => context.attempt.number === number)?.end(failure);
      while (state(number) === "running") await nextTurn();
    },
    attempts: (number: number) => inStore((store) => store.attempts(FAKE_REPO, number)),
    state,
    async close() {
      github.before = async () => {};
      for (const { end } of runs) end();
      await engine.starts.stop();
      await engine.night.stop();
      await engine.runner.idle();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export type StartsWorld = Awaited<ReturnType<typeof startsWorld>>;

/** The same, with docs tickets of these numbers. */
export const docsWorld = (...numbers: number[]) =>
  startsWorld(...numbers.map((number) => issue(number, DOCS_TICKET)));
