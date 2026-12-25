// The piece world (piece-world.ts) with a run that hands in small pull requests while it works on
// (piece-going.ts): its agent waits where its shell says `until`, and goes on once the test makes that file.
import { readFileSync, writeFileSync } from "node:fs";
import { expect } from "vitest";
import { newsFile } from "../engine/src/conductor/piece-brief.ts";
import { KEY } from "./cant-do-world.ts";
import { wait } from "./limit-world.ts";
import {
  type PieceOptions,
  type PieceWorld,
  part,
  pieceWorld,
  untilClosed,
} from "./piece-world.ts";

/** Shell that waits until the test makes the file `name`: for long, but a test that never does ends. */
export const until = (name: string) =>
  `echo > "$here/at-${name}"
i=0; until [ -e "$here/${name}" ] || [ $i -ge 2000 ]; do i=$((i + 1)); sleep 0.02; done
`;

/** The part `n`, then the agent waits until the test makes the file `then`. */
export const partThen = (n: number, then: string, words?: Parameters<typeof part>[1]) =>
  `${part(n, words)}${until(then)}`;

/** The world whose first run is at work, and has got to where it waits for `at`. */
export async function going(turns: string[], at: string, options: PieceOptions = {}) {
  const w = await pieceWorld(turns, { partsMs: 20, ...options });
  untilClosed(w);
  w.pass(60_000);
  await w.engine.starts.poll();
  await w.engine.starts.idle();
  await reaches(w, at);
  return w;
}

/** Has the agent go on from where it waits for `name`; with `to`, until it waits for that. */
export async function goOn(w: PieceWorld, name: string, to?: string) {
  writeFileSync(w.file(name), "");
  if (to) await reaches(w, to);
  else await w.engine.runner.idle();
}

export const reaches = (w: PieceWorld, name: string) =>
  expect.poll(() => w.exists(`at-${name}`), wait).toBe(true);

/** Looks at the ticket's parts until this run's are these. */
export const become = (w: PieceWorld, pieces: string[], run = 1, long = wait) =>
  expect
    .poll(async () => {
      await w.look();
      return w.pieces(run);
    }, long)
    .toEqual(pieces);

/** What the run was told so far of what it handed in; "" for nothing. */
export function told(w: PieceWorld, run = 1): string {
  const log = w.attempts()[run - 1]?.log;
  try {
    return readFileSync(newsFile(log as string), "utf8");
  } catch {
    return "";
  }
}

/** Waits until the run is told that. */
export const hears = (w: PieceWorld, words: string, run = 1) =>
  expect.poll(() => told(w, run), wait).toContain(words);

/** How many of the ticket's tries failed since something landed. */
export const failed = (w: PieceWorld) => w.read((s) => s.failedTries(KEY.repo, KEY.number));

/** The next run, an hour later, knows that two parts are in. */
export async function nextKnowsTwo(w: PieceWorld) {
  await w.settle();
  expect(w.pieces()).toEqual(["1 landed", "2 landed"]);
  w.pass(60 * 60_000);
  await w.go();
  expect(w.brief(2)).toContain("2 small parts of the work are in it already");
  await w.settle();
  expect(w.state()).toBe("in_review");
}

/** The run's agent works still, undisturbed. */
export const isGoing = (w: PieceWorld) => {
  expect(w.state()).toBe("running");
  expect(w.attempts().at(-1)?.outcome).toBe("running");
};
