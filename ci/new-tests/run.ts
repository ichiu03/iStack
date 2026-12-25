// Entry point for `.github/workflows/new-tests.yml`, and for a run by hand:
// `node ci/new-tests/run.ts <base> [<head>]`. NOTHING_CHANGES holds why nothing should change, if
// so. Exits 1 when a new test doesn't prove anything, 2 when that can't be told, and 0 otherwise.
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkNewTests } from "./check.ts";
import { hasOwnSpace } from "./own-space.ts";

/** A few minutes less than the job has (`timeout-minutes` in the workflow), its set-up counted in. */
const MOST_MS = 38 * 60_000;
const EXITS = { proved: 0, apart: 0, failed: 1, inconclusive: 2 };

const [base, head = "HEAD"] = process.argv.slice(2);
if (!base) throw new Error("usage: node ci/new-tests/run.ts <base> [<head>]");
const scratch = mkdtempSync(join(tmpdir(), "new-tests-"));
try {
  const { result, text } = await checkNewTests({
    repo: resolve(import.meta.dirname, "../.."),
    scratch,
    base,
    head,
    unchanged: process.env.NOTHING_CHANGES || null,
    ms: MOST_MS,
  });
  if (!hasOwnSpace())
    console.log(
      "Its runs could reach this machine's other processes: there is no way here to keep them apart.",
    );
  console.log(text);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  const plain = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");
  if (summary) appendFileSync(summary, `<pre>\n${plain}\n</pre>\n`);
  process.exitCode = EXITS[result];
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
