// Reads test files (test-syntax.ts) in a program of its own, for dodges.ts. They are the change's, and that
// reading isn't done in steps: one made to take for ever would stop the whole engine, and this it can end.
// Run by itself, this is that program: texts in, what each holds out, null for one it can't read.
import { execFile } from "node:child_process";
import { text } from "node:stream/consumers";
import { type Tests, testsOf } from "./test-syntax.ts";

/** Reading the biggest test file of this repo takes a hundredth of a second. */
const MOST_MS = 10_000;
const MOST_ANSWERED = 64 * 2 ** 20;

const read = (source: string): Tests | null => {
  try {
    return testsOf(source);
  } catch {
    return null; // too deep, or a template that never ends
  }
};

/** What each of `sources` holds, null for one that can't be read; null for all once it takes too long. */
export function readTests(
  sources: string[],
  { signal, most = MOST_MS }: { signal?: AbortSignal; most?: number } = {},
): Promise<(Tests | null)[]> {
  if (!sources.length) return Promise.resolve([]);
  // Under Electron it is a node only with this, as the engine itself.
  const { ELECTRON_RUN_AS_NODE } = process.env;
  const env = ELECTRON_RUN_AS_NODE ? { ELECTRON_RUN_AS_NODE } : {};
  const limits = { timeout: most, killSignal: "SIGKILL" as const, maxBuffer: MOST_ANSWERED };
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--max-old-space-size=1024", import.meta.filename],
      { env, ...limits, ...(signal && { signal }) },
      (error, out) => resolve(error ? sources.map(() => null) : JSON.parse(out)),
    );
    child.stdin?.on("error", () => {}); // it ended first: told above
    child.stdin?.end(JSON.stringify(sources));
  });
}

if (import.meta.main) {
  const sources = JSON.parse(await text(process.stdin)) as string[];
  process.stdout.write(JSON.stringify(sources.map(read)));
}
