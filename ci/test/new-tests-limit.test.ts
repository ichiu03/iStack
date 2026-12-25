import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { BrokenCopy } from "../new-tests/broken-copy.ts";
import { Clock } from "../new-tests/clock.ts";
import { cantLoad, failsThere, newRow, onBrokenCode, overall } from "../new-tests/verdicts.ts";
import { judged, VITEST } from "./new-tests-repo.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const SIZE = 'import { size } from "../src/size.ts";\n';
const size = (n: number) => `export function size() { return ${n}; }\n`;

describe("the check's own time limit", () => {
  it("ends it, with what it settled and each test it didn't get to by name", async () => {
    const time = new AbortController();
    const marker = join(await tempDir(), "stuck");
    // Its last test says when the ones before it are written down, and then never ends by itself.
    const stuck = `
it("never ends", async () => {
  expect(size()).toBe(2);
  while (!existsSync("../now-results.json") || !readFileSync("../now-results.json", "utf8").includes("checks nothing"))
    await new Promise((r) => setTimeout(r, 20));
  writeFileSync(${JSON.stringify(marker)}, "");
  await new Promise(() => {});
}, 20_000);\n`;
    const pr = judged(
      { "src/size.ts": size(1) },
      {
        "src/size.ts": size(2),
        "test/size.test.ts": `import { existsSync, readFileSync, writeFileSync } from "node:fs";
${VITEST}${SIZE}it("grew", () => { expect(size()).toBe(2); });
it("checks nothing", () => { size(); });${stuck}`,
      },
      ...([null, null, time.signal] as const),
    );
    const poll = setInterval(() => existsSync(marker) && time.abort(), 20);
    const { result, text, said, left } = await pr.finally(() => clearInterval(poll));
    expect(said("checks nothing")).toMatch(/^FAILED: Proves nothing: it has no assertion/);
    expect(said("grew")).toMatch(/^UNPROVEN: Not reached: .* had run on the old code/);
    expect(said("never ends")).toMatch(/^UNPROVEN: Not reached: .* had run on this PR's own/);
    expect(result).toBe("inconclusive");
    expect(text).toMatch(/^Inconclusive, which isn't a pass[\s\S]*Its 10 minutes weren't enough/);
    expect(left).toEqual([]);
  }, 120_000);

  it("gives tests whose share of it ran out what the others leave, from where they were", async () => {
    const tried: Record<string, number[]> = {};
    const real = BrokenCopy.prototype.try;
    const asked = vi.spyOn(BrokenCopy.prototype, "try");
    asked.mockImplementation(async function (this: BrokenCopy, group) {
      const found = await real.call(this, group, 1e12); // so a share is over at once
      for (const [test, one] of found) tried[test] = [...(tried[test] ?? []), one?.tried ?? 0];
      return found;
    });
    onTestFinished(() => asked.mockRestore());
    const { result, said } = await judged(
      { "src/size.ts": size(1) },
      {
        "src/tax.ts": `const twice = (n: number) => n * 2;
const isBig = (n: number) => n > 100;
const isOdd = (n: number) => n % 2 === 1;
export const tax = (n: number) => [twice(n), isBig(n), isOdd(n)];\n`,
        // Whatever is broken last is reached first, and each of these minds another.
        "test/tax.test.ts": `${VITEST}import { tax } from "../src/tax.ts";
it("is due", () => { const [due] = tax(1) ?? [2]; expect(due).toBe(2); });
it("isn't big", () => { const [, big] = tax(1) ?? [2, false]; expect(big).toBe(false); });\n`,
      },
    );
    expect(said("is due")).toMatch(/^ok: .* it fails once the code is broken/);
    expect(result).toBe("proved");
    // One break a round, however little time that has, on top of those they met together before.
    expect(tried).toEqual({ "is due": [1, 2, 3, 4], "isn't big": [1, 2, 3] });
  }, 120_000);

  const slow = [{ message: "tax is not a function", assertion: false }];
  it.each([
    ["whose file can't load on the old code", cantLoad("Cannot find module 'x'")],
    ["that failed there before any check in it", failsThere(slow, false, null)],
    ["of the whole app", failsThere(slow, true, null)],
    ["that is a new row", newRow(true)],
  ])("never excuses a test there was no time to try on broken code: one %s", (_which, why) => {
    const tries = { noticed: null, reached: 9, tried: 1, crashed: 0, stopped: "time" as const };
    const found = onBrokenCode(tries, why);
    expect(found).toMatchObject({ result: "inconclusive", unreached: true });
    expect(found.why).toContain("Not reached:");
    expect(overall([{ file: "a", test: "b", ...found }])).toBe("inconclusive");
  });

  it("is over once its time is, though the signal for it is late", () => {
    const { signal } = new AbortController();
    expect([new Clock(0, signal).over, new Clock(0, signal).left]).toEqual([true, 0]);
    expect(new Clock(60_000, signal).over).toBe(false);
  });

  it("is a few minutes less than its job has on GitHub", async () => {
    const read = (path: string) => readFile(join(ROOT, path), "utf8");
    const job = /timeout-minutes: (\d+)/.exec(await read(".github/workflows/new-tests.yml"))?.[1];
    const own = /MOST_MS = (\d+) \* 60_000/.exec(await read("ci/new-tests/run.ts"))?.[1];
    expect(Number(job) - Number(own)).toBeGreaterThanOrEqual(5);
  });
});

const spaces = ["--user", "--map-current-user", "--pid", "--fork", "--mount-proc", "true"];
const apart = process.platform === "linux" && spawnSync("unshare", spaces).status === 0;

// Broken, code that ends a run's leftover programs ended GitHub's runner, so its job said nothing.
it.skipIf(!apart)(
  "keeps the tests it runs from the machine's other programs",
  async () => {
    const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", "not-theirs"]);
    onTestFinished(() => void other.kill());
    await vi.waitFor(() => expect(other.pid).toBeDefined());
    const { said } = await judged(
      { "src/size.ts": size(1) },
      {
        "src/size.ts": size(2),
        "test/size.test.ts": `import { readdirSync, readFileSync } from "node:fs";
${VITEST}${SIZE}const said = (pid) => { try { return readFileSync(\`/proc/\${pid}/cmdline\`, "utf8"); } catch { return ""; } };
it("sees them not", () => {
  expect(readdirSync("/proc").filter((pid) => said(pid).endsWith("not-theirs\\0"))).toEqual([]);
  expect(size()).toBe(2);
});\n`,
      },
    );
    expect(said("sees them not")).toMatch(/^ok: Fails on the old code: a check in it didn't hold/);
  },
  120_000,
);

it("runs a test that lists the repo's files as it runs outside the check", async () => {
  const { said } = await judged(
    { "src/size.ts": size(1), ".gitignore": "node_modules/\n" },
    {
      "src/size.ts": size(2),
      "test/size.test.ts": `import { execFileSync } from "node:child_process";
${VITEST}${SIZE}it("lists them", () => {
  const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], { encoding: "utf8" });
  expect(files.split("\\n")).not.toContain("node_modules");
  expect(size()).toBe(2);
});\n`,
    },
  );
  expect(said("lists them")).toMatch(/^ok: Fails on the old code: .*expected 1 to be 2/);
}, 120_000);
