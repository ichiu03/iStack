// An agent's own last words, from its run's log (engine/src/conductor/last-words.ts).
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { firstSentences, lastWords, SAID_ALL } from "../src/conductor/last-words.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "words-"));
});
afterEach(() => rm(dir, { recursive: true }));

const read = async (...lines: string[]) => {
  const log = join(dir, "run.log");
  await writeFile(log, `${lines.join("\n")}\n`);
  return lastWords(log);
};

it("are what follows the last result, up to what the engine wrote after", async () => {
  expect(
    await read(
      ...["I will look.", "result: success, $1.20 estimated", "Not these.", "tool: Bash"],
      ...["result: success (error), $2.00 estimated", "I stopped.", "", "No file."],
      ...["snapshot: 0 files", "ended: failed"],
    ),
  ).toBe("I stopped.\nNo file.");
});

it("are all of it up to the line that ends it, whatever comes after or it says itself", async () => {
  const said = ["I stopped.", "ended: failed is what I saw.", "ledger: $1"];
  const later = [SAID_ALL, "a line some later engine writes", "ended: failed"];
  const result = "result: success, $1.20 estimated";
  expect(await read(result, ...said, ...later)).toBe(said.join("\n"));
  // As a run that goes on with an earlier conversation has it.
  expect(await read(`${result} for the whole conversation`, ...said, ...later)).toBe(
    said.join("\n"),
  );
  expect(await read(result, ...later)).toBeNull();
});

it.each([
  "saved its work: git fetch /x refs/istack/saved/7-1",
  "couldn't save all its work: x",
  "it listed 1 other problem",
])("don't take in what the engine wrote in an older log: %s", async (line) => {
  expect(await read("result: success, $1.20 estimated", "I stopped.", line)).toBe("I stopped.");
});

it("are none when it never ended by itself, said nothing, or left no log", async () => {
  expect(await read("I will look.", "ended: killed")).toBeNull();
  expect(await read("result: success, $1.20 estimated", "ended: failed")).toBeNull();
  expect(await lastWords(join(dir, "gone.log"))).toBeNull();
});

it("are cut to their first sentences, without markdown's marks", () => {
  const text = "## Why\n- **I stopped**: `a.ts` isn't there. It is v1.2 only.\nMore. And more.";
  expect(firstSentences(text, 2, 200)).toBe("Why I stopped: a.ts isn't there. It is v1.2 only.");
  expect(firstSentences("x".repeat(50), 1, 10)).toBe(`${"x".repeat(9)}…`);
});
