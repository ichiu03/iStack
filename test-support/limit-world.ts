// The one-owner world for the daily limit of $200: what else today cost, a run's transcripts as they grow, and
// the next look at what is due, over the test's own clock.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect } from "vitest";
import type { Attempt } from "../engine/src/api.ts";
import { KEY } from "./cant-do-world.ts";
import { type Act, MARKER } from "./fake-resuming-claude.ts";
import { approvedWorld, filesUnder } from "./one-owner-world.ts";

export const HOUR = 3_600_000;
export const wait = { timeout: 15_000, interval: 20 };

/** A line of a transcript: one message that wrote `tokens`; a million of them are $20. */
export const message = (id: string, output_tokens: number, usage: object = {}) =>
  `${JSON.stringify({
    type: "assistant",
    timestamp: new Date().toISOString(),
    message: {
      id,
      model: "claude-opus-5-5",
      content: [],
      usage: { input_tokens: 0, output_tokens, ...usage },
    },
  })}\n`;

export async function limitWorld(...plan: Act[]) {
  const w = await approvedWorld(...plan);
  const more: ReturnType<typeof w.newEngine>[] = [];
  const last = () => w.attempts().at(-1) as Attempt;
  /** The transcript of the last run, once its claude writes one. */
  async function transcript() {
    const { session } = last();
    const find = () =>
      existsSync(w.w.claudeProjects)
        ? filesUnder(w.w.claudeProjects, []).find((path) => path.endsWith(`${session}.jsonl`))
        : undefined;
    await expect.poll(find, wait).toBeTruthy();
    return find() as string;
  }
  return {
    ...{ ...w, last, transcript },
    failures: () => w.read((store) => store.failedAttempts(KEY.repo, KEY.number)),
    /** Other work of today cost `usd`. */
    others: (usd: number) =>
      w.read((store) => {
        const at = w.clock.now.toISOString();
        store.endAlfredRun(store.startAlfredRun("other", 0, at), usd, at);
      }),
    setLimit: (on: "on" | "off") => writeFile(w.file("settings"), `daily_limit=${on}\n`),
    /** The registry from now on, its limit as `text` has it. */
    async limitIs(text: string, name = "agents.yaml") {
      const now = readFileSync(w.runner.deps.registryFile, "utf8");
      const registryFile = w.file(name);
      await writeFile(
        registryFile,
        now.replace(/daily_cap_usd:[^#\n]*/, `daily_cap_usd: ${text} `),
      );
      Object.assign(w.runner.deps, { registryFile });
    },
    /** One look at what is due, a minute later; what starts goes on. */
    async look(starts = w.starts) {
      w.pass(60_000);
      await starts.poll();
      await starts.idle();
    },
    /** Another engine on the store, ended with this one; `minuteMs`: how long a minute of quiet takes. */
    another(minuteMs?: number) {
      const engine = w.newEngine(minuteMs);
      more.push(engine);
      return engine;
    },
    ended: (outcome: string) =>
      expect
        .poll(() => [w.attempts().length, last().outcome], wait)
        .toEqual([w.attempts().length, outcome]),
    /** The next run is at work, and what it was given. */
    async goesOn(attempt: number) {
      await expect.poll(async () => (await w.calls()).length, wait).toBe(attempt);
      return (await w.calls())[attempt - 1];
    },
    /** Where a helper of the last run writes. */
    async helper(name: string) {
      const path = join(
        (await transcript()).replace(/\.jsonl$/, ""),
        "subagents",
        `agent-${name}.jsonl`,
      );
      await mkdir(dirname(path), { recursive: true });
      return path;
    },
    async close() {
      for (const { runner, starts } of more) {
        await runner.stopAll();
        await runner.idle();
        await starts.stop();
      }
      await w.close();
    },
  };
}

export type LimitWorld = Awaited<ReturnType<typeof limitWorld>>;

/** That world with its first run at work: it has said a word. */
export async function working(...plan: Act[]): Promise<LimitWorld> {
  const w = await limitWorld(...plan);
  await w.look();
  const path = await w.transcript();
  await expect.poll(() => readFileSync(path, "utf8"), wait).toContain(MARKER);
  return w;
}
