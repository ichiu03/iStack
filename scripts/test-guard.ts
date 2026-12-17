// The test-change guard, Layer 5's anti-gaming hook: a PR that modifies, renames or deletes a test
// that exists on the base branch fails until the user adds the tests-approved label. Added tests
// pass freely. `.github/workflows/test-guard.yml` runs it as
// `node scripts/test-guard.ts <base> <head>`, with TESTS_APPROVED=true when the PR has the label.
import { execFileSync } from "node:child_process";
import { runCli } from "../engine/src/cli-run.ts";

export const APPROVAL_LABEL = "tests-approved";

/** A test: any `*.test.ts`, anything under an `e2e/` folder, or an Alfred-style `test-*.sh`. */
function isTest(path: string): boolean {
  return /\.test\.ts$|(^|\/)e2e\/|(^|\/)test-[^/]*\.sh$/.test(path);
}

/**
 * The base branch's tests a diff changes, by their base path, from `git diff --name-status -z`
 * output (NUL-separated, so no path is quoted). Every status but added counts: a rename or copy
 * entry carries the base path first, then the new one.
 */
export function changedTests(nameStatus: string): string[] {
  const fields = nameStatus.split("\0");
  const changed: string[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const [status, path] = [fields[i], fields[i + 1]];
    i += /^[RC]/.test(status) ? 3 : 2;
    if (status !== "A" && !status.startsWith("C") && isTest(path)) changed.push(path);
  }
  return changed;
}

/** The guard's verdict on a PR: a message to print, or an error that fails the check. */
async function main([base, head]: string[]): Promise<string> {
  if (!base || !head) throw new Error("usage: node scripts/test-guard.ts <base> <head>");
  // Three dots: what the PR changed since it left the base branch, as GitHub shows it.
  const diff = execFileSync("git", ["diff", "--name-status", "-z", "-M", `${base}...${head}`], {
    encoding: "utf8",
  });
  const changed = changedTests(diff);
  if (changed.length === 0) return "No existing tests changed.";
  const list = changed.map((path) => `  ${path}`).join("\n");
  if (process.env.TESTS_APPROVED === "true") {
    return `This PR changes existing tests, approved with the ${APPROVAL_LABEL} label:\n${list}`;
  }
  throw new Error(
    `This PR changes existing tests:\n${list}\n` +
      `Review these changes, then add the ${APPROVAL_LABEL} label to pass this check.`,
  );
}

if (import.meta.main) runCli(main);
