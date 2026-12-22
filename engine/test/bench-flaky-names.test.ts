// A golden case's `flaky_tests` only works if Vitest itself skips the tests it names, and a name it
// doesn't match skips nothing, without a word. So this runs the real Vitest with the filter that
// validation and grading both pass it (`skipPattern`).
import { execFile } from "node:child_process";
import { mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { skipPattern } from "../src/bench/validate.ts";

const REPO = join(import.meta.dirname, "..", "..");

const SUITE = `import { describe, it } from "vitest";
describe("a store", () => { it("waits for the lock", () => {}); it("opens", () => {}); });
it("writes both lines", () => {});
`;

/** The full names of the tests Vitest ran, given these `flaky_tests`. */
async function ran(dir: string, flaky: string[]): Promise<string[]> {
  const vitest = join(REPO, "node_modules", "vitest", "vitest.mjs");
  const out = join(dir, "results.json");
  const args = ["run", "--reporter", "json", "--outputFile", out, ...skipPattern(flaky)];
  await promisify(execFile)(process.execPath, [vitest, ...args], { cwd: dir });
  const { testResults } = JSON.parse(await readFile(out, "utf8")) as {
    testResults: {
      assertionResults: { ancestorTitles: string[]; title: string; status: string }[];
    }[];
  };
  return testResults
    .flatMap((file) => file.assertionResults)
    .filter((test) => test.status === "passed")
    .map((test) => [...test.ancestorTitles, test.title].join(" > "));
}

it("skips a listed test by the name Vitest prints, in a describe or not, and no other", async () => {
  const dir = await mkdtemp(join(tmpdir(), "istack-test-"));
  await symlink(join(REPO, "node_modules"), join(dir, "node_modules"));
  await writeFile(join(dir, "suite.test.ts"), SUITE);

  const all = ["a store > waits for the lock", "a store > opens", "writes both lines"];
  expect(await ran(dir, [])).toEqual(all);
  expect(await ran(dir, ["a store > waits for the lock"])).toEqual(all.slice(1));
  expect(await ran(dir, ["writes both lines"])).toEqual(all.slice(0, 2));
  expect(await ran(dir, ["a store waits for the lock"])).toEqual(all); // not the name Vitest prints
}, 60_000);
