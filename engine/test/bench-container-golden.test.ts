// Every golden case through a whole benchmark run in the container, with its answer known: a stand-in
// for `claude` commits the case's real fix in one arm and nothing in the other. Packages come from
// the registry and grading runs in its own sandbox, so this shows a correct fix can pass, which the
// first smoke run couldn't. No model. Slow, so .github/workflows/bench-container.yml names it.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inContainer } from "../src/bench/container.ts";
import { type GoldenCase, readCases } from "../src/bench/golden.ts";
import { type AttemptResult, foldResults, readResults } from "../src/bench/results.ts";
import { runCommand } from "../src/bench/run-command.ts";

const REPO = join(import.meta.dirname, "..", "..");

/** Commits the fix (iStack's arm, the one given --effort) or nothing, then asks for a PR. */
const ORACLE = (fixes: string) => `#!/bin/sh
[ "$1" = --version ] && { echo "0.0.0 (oracle)"; exit 0; }
cat > /dev/null
arm=control; box=
while [ $# -gt 0 ]; do
  case "$1" in --effort) arm=istack;; --add-dir) box="$2";; esac
  shift
done
test -x node_modules/.bin/vitest || { echo "no packages" >&2; exit 1; }
name="$(basename "$PWD")"
if [ $arm = istack ]; then git apply --index "${fixes}/\${name%%.*}.patch" || exit 1; fi
git commit -q --allow-empty -m "Work on the ticket" || exit 1
for file in pr.md pr-title.txt pr-body.md; do echo "Work" > "$box/$file"; done
echo '{"type":"result","subtype":"success","is_error":false,"result":"done"}'
`;

/** A folder with each case's real fix as a patch and, in `bin`, the stand-in that commits them. */
async function oracleWorld(cases: GoldenCase[]) {
  const world = await mkdtemp(join(homedir(), "golden-"));
  const bin = join(world, "bin");
  await mkdir(bin);
  for (const { id, baseCommit, fixCommit } of cases) {
    const diff = ["diff", "--binary", baseCommit, fixCommit];
    const patch = execFileSync("git", diff, { cwd: REPO, maxBuffer: 1 << 26 });
    await writeFile(join(world, `${id}.patch`), patch);
  }
  await writeFile(join(bin, "claude"), ORACLE(world), { mode: 0o755 });
  return { world, bin };
}

const row = ({ case: id, arm, hidden_tests, suite }: AttemptResult) =>
  `${id}: ${arm === "istack" ? "fix" : "base"}, hidden ${hidden_tests}, suite ${suite}`;

/** Whether an attempt came out other than its arm should: its grading log is then printed. */
const surprising = ({ arm, hidden_tests, suite }: AttemptResult) =>
  suite !== "pass" || hidden_tests !== (arm === "istack" ? "pass" : "fail");

describe.runIf(inContainer())("the golden set in the container", () => {
  it(
    "grades each case's real fix a pass, and the base commit a fail on the hidden tests alone",
    async () => {
      const cases = await readCases(join(REPO, "bench", "golden"));
      const { world, bin } = await oracleWorld(cases);
      const env = {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        CLAUDE_CODE_OAUTH_TOKEN: "test-token",
      };
      const root = join(world, "runs");
      const say = (line: string) => console.log(line);
      await runCommand({ repeats: 1, concurrency: 1, root }, { env, say });

      const dir = join(root, (await readdir(root))[0] as string);
      const attempts = foldResults(await readResults(join(dir, "results.jsonl")));
      const rows = attempts.map(row).sort();
      console.log(rows.join("\n"));
      for (const line of attempts.filter(surprising)) {
        console.log(`${row(line)}\n${await readFile(join(dir, line.grading as string), "utf8")}`);
      }
      expect(rows).toEqual(
        cases
          .flatMap(({ id }) => [
            `${id}: base, hidden fail, suite pass`,
            `${id}: fix, hidden pass, suite pass`,
          ])
          .sort(),
      );
      expect(attempts.filter((line) => line.harness_error)).toEqual([]);
    },
    40 * 60_000,
  );
});
