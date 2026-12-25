// The piece world (piece-world.ts) at the daily limit of $200: what else its day cost, and a run that is at
// work, or that the limit has paused.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { message, wait } from "./limit-world.ts";
import { type PieceOptions, type PieceWorld, pieceWorld, untilClosed } from "./piece-world.ts";

/** Other work of now cost `usd`. */
export const others = (w: PieceWorld, usd: number) =>
  w.read((store) => {
    const at = w.clock.now.toISOString();
    store.endAlfredRun(store.startAlfredRun("other", 0, at), usd, at);
  });

export const setLimit = (w: PieceWorld, on: "on" | "off") =>
  writeFile(w.file("settings"), `daily_limit=${on}\n`);

/** A world whose first run has done `turn` and is at work still, until `closeWorlds`; those after it do `rest`. */
export async function atWork(turn: string, rest: string[], options?: PieceOptions) {
  const w = await pieceWorld([`${turn}echo > "$here/at-work"\nexec sleep 600\n`, ...rest], options);
  untilClosed(w);
  w.pass(60_000);
  await w.engine.starts.poll();
  await w.engine.starts.idle();
  await expect.poll(() => w.exists("at-work"), wait).toBe(true);
  // Its conversation, which its next run goes on in.
  const folder = join(w.engine.runner.deps.claudeProjects, "clone");
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, `${w.attempts()[0]?.session}.jsonl`), message("m1", 1000));
  return w;
}

/** The day's limit is reached, which pauses what is at work. */
export async function pause(w: PieceWorld) {
  others(w, 200);
  await w.engine.runner.idle();
  expect(w.attempts().at(-1)?.outcome).toBe("paused");
}
