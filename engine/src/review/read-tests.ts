// Reads test files (test-syntax.ts) in a program of its own, for dodges.ts. They are the change's, and that
// reading isn't done in steps: one made to take for ever would stop the whole engine, and this it can end.
// Run by itself, this is that program: texts in, what each holds out, null for one it can't read.
import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import type { Source } from "./test-calls.ts";
import { type Tests, testsOf } from "./test-syntax.ts";

/**
 * How long it may take, and how long when it is asked once more: reading the biggest test file of this repo
 * takes a hundredth of a second, but a Mac with a lot to do may not even start a program in the first.
 */
export const LIMITS_MS = [10_000, 60_000];
const MOST_ANSWERED = 64 * 2 ** 20;
/** So many letters, at most, are handed over at a time, unless one file is longer. */
const MOST_AT_ONCE = 4 * 2 ** 20;

const read = (source: Source): Tests | null => {
  try {
    return testsOf(source);
  } catch {
    return null; // too deep, or a template that never ends
  }
};

interface Asked {
  signal?: AbortSignal;
  /** Each time it is asked, the most it may take. */
  limits?: number[];
}

/**
 * What each of `sources` holds, null for one that can't be read. What there was no time for is asked about
 * once more, from the one it was at; then those are null too. It never throws.
 */
export async function readTests(sources: Source[], { signal, limits = LIMITS_MS }: Asked = {}) {
  const read: (Tests | null)[] = [];
  for (const most of limits) {
    const end = Date.now() + most;
    for (let isDone = true; isDone && read.length < sources.length && !signal?.aborted; ) {
      const some = batch(sources, read.length);
      const left = Math.max(1, end - Date.now());
      const said = await answers(some, left, signal).catch(() => []);
      read.push(...said);
      isDone = said.length === some.length;
    }
  }
  return sources.map((_, at) => read[at] ?? null);
}

const sizeOf = (source: Source = "") =>
  typeof source === "string" ? source.length : source.page.length;

/** The next of `sources` that are handed over together: at least one. */
function batch(sources: Source[], from: number): Source[] {
  let [to, size] = [from, 0];
  while (to < sources.length && (to === from || size + sizeOf(sources[to]) <= MOST_AT_ONCE)) {
    size += sizeOf(sources[to]);
    to += 1;
  }
  return sources.slice(from, to);
}

/** What the program says of each of `sources`, up to where it ended. Rejects when it can't be asked. */
async function answers(sources: Source[], most: number, signal?: AbortSignal) {
  // Under Electron it is a node only with this, as the engine itself.
  const { ELECTRON_RUN_AS_NODE } = process.env;
  const env = ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE } : {};
  const limits = { timeout: most, killSignal: "SIGKILL" as const, maxBuffer: MOST_ANSWERED };
  const asked = JSON.stringify(sources);
  const out = await new Promise<string>((resolve) => {
    const child = execFile(
      process.execPath,
      ["--max-old-space-size=1024", import.meta.filename],
      { env, ...limits, ...(signal && { signal }) },
      (_error, said) => resolve(said),
    );
    child.stdin?.on("error", () => {}); // it ended first: told by what it didn't say
    child.stdin?.end(asked);
  });
  // Only whole lines: the last may be cut off.
  const lines = out.split("\n").slice(0, -1);
  return lines.map((line) => JSON.parse(line) as Tests | null);
}

if (import.meta.main) {
  const sources = JSON.parse(await text(process.stdin)) as Source[];
  for (const source of sources) process.stdout.write(`${JSON.stringify(read(source))}\n`);
}
