// One ticket, #7, and one agent on it to the end: the real Claude Code adapter with real git, a `claude`
// on PATH that goes on with conversations (fake-resuming-claude.ts), and the watch that starts what is
// due, over a clock the test moves. Nothing polls by itself, and nothing here touches ~/.istack or ~/.claude.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { routingInput } from "../engine/src/conductor/route.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import type { Gh } from "../engine/src/gh.ts";
import { loadPrices } from "../engine/src/ledger/prices.ts";
import { KEY, storeAt } from "./cant-do-world.ts";
import type { Act } from "./fake-resuming-claude.ts";
import { FAKE_REPO, issue, world } from "./github-fake.ts";
import { DOCS_TICKET, fakeRunGh, REGISTRY, type RunIssue, runWorld } from "./worker-fake.ts";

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

export async function oneOwnerWorld(...plan: Act[]) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  await writeFile(file("plan.json"), JSON.stringify(plan));
  const script = join(import.meta.dirname, "fake-resuming-claude.ts");
  const own = `FAKE_PLAN='${file("plan.json")}' FAKE_CALLS='${file("calls.jsonl")}'`;
  const shim = `#!/bin/sh\n${own} exec '${process.execPath}' '${script}' "$@"\n`;
  await writeFile(join(w.bin, "claude"), shim, { mode: 0o755 });
  const git = (dir: string, ...args: string[]) =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const github = { issue: issue(7, DOCS_TICKET) as RunIssue, pr: "OPEN" };
  const calls: string[][] = [];
  const answer = fakeRunGh(() => world(github.issue), w.prsFile, calls);
  /** The ticket's PR as GitHub has it: at the newest commit of the branch pushed. */
  const gh: Gh = async (args) => {
    const said = await answer(args);
    if (!args.join(" ").startsWith("pr view")) return said;
    const [branch = ""] = Object.keys(JSON.parse(await readFile(w.prsFile, "utf8")));
    const headRefOid = git(w.origin, "rev-parse", branch);
    const facts = { state: github.pr, headRefOid, body: "The page.", mergeable: "MERGEABLE" };
    return JSON.stringify({
      ...facts,
      headRefName: branch,
      baseRefName: "main",
      title: "Its page",
    });
  };
  const clock = { now: new Date(2026, 11, 21, 12) };
  const store = storeAt(file("conductor.db"));
  const { read, attempts } = store;
  /** An engine on the store: a runner, and its watch of starts. */
  const newEngine = () => {
    const runner = new Runner({
      ...{ storeFile: file("conductor.db"), registryFile: REGISTRY, gh, env: w.env },
      ...{ settingsFile: file("settings"), ledgerFile: file("ledger.jsonl"), sandbox: true },
      ...{ claudeProjects: w.claudeProjects, prices: () => loadPrices(PRICES) },
      isolation: { mirrorsDir: file("mirrors"), workDir: file("work"), remote: () => w.origin },
      timing: { minuteMs: 60_000, tickMs: 20, graceMs: 300, fetchMs: 10_000, scanRetryMs: 1 },
      now: () => clock.now,
    });
    const places = { workDir: file("work"), runsDir: file("runs") };
    return { runner, starts: new Starts({ runner, places, repo: FAKE_REPO }) };
  };
  const engine = newEngine();
  const input = () => routingInput(REGISTRY, file("settings"), engine.runner.agents);
  const sync = async () => store.syncTicket(await input(), gh, clock.now);
  await sync();

  return {
    ...{ w, file, github, clock, read, sync, newEngine, ghCalls: calls },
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
    ledger: () =>
      readFileSync(file("ledger.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
    /** Merges a change of `path` into the default branch on GitHub. */
    async merges(path: string, title: string) {
      await writeFile(join(w.checkout, path), "changed\n");
      git(w.checkout, "add", ".");
      const by = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      git(w.checkout, ...by, "commit", "-qm", title);
      git(w.checkout, "push", "-q", "origin", "main");
    },
    /** The ticket's kept conversations. */
    conversations: () => filesUnder(file("conversations"), []),
    async close() {
      await engine.runner.stopAll();
      await engine.runner.idle();
      await engine.starts.stop();
    },
  };
}

export type OneOwnerWorld = Awaited<ReturnType<typeof oneOwnerWorld>>;
