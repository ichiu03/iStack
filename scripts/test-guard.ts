// The test-change guard, Layer 5's anti-gaming hook: a PR that modifies, renames or deletes a
// protected file on the base branch (a test, or a check that judges the tests) fails until the user
// adds the tests-approved label. Added files pass freely, except workflows. A later push that changes protected files
// again removes the label. `.github/workflows/test-guard.yml` runs the base branch's copy of this
// script; it only reads the PR's commits with git, never runs them.
import { execFileSync } from "node:child_process";
import { runCli } from "../engine/src/cli-run.ts";
import { runGh } from "../engine/src/gh.ts";

export const APPROVAL_LABEL = "tests-approved";

/** CI workflows: even an added one needs approval, since it could fake another check's result. */
const WORKFLOWS = /^\.github\/workflows\//;

/**
 * Protected: tests (`*.test.ts`, `e2e/`, `test/` folders, `test-*.sh`, `test-support/`) and what
 * judges them: test, lint and type config, `package.json`, CI workflows, the review rules, the
 * fast-test hook, and this guard with the engine code it imports.
 */
const PROTECTED = [
  /\.test\.ts$/,
  /(^|\/)(e2e|test)\//,
  /(^|\/)test-[^/]*\.sh$/,
  /^test-support\//,
  /^(vitest|playwright)\.config\.ts$/,
  /^(biome\.json|\.jscpd\.json|tsconfig[^/]*\.json|package\.json|REVIEW\.md)$/,
  WORKFLOWS,
  /^\.claude\/hooks\/fast-tests\.sh$/,
  /^scripts\/test-guard/,
  /^engine\/src\/(cli-run|gh)\.ts$/,
];

function isProtected(path: string): boolean {
  return PROTECTED.some((pattern) => pattern.test(path));
}

/** One `git diff --name-status` entry: a rename carries the base path, then the new one. */
interface Entry {
  status: string;
  paths: string[];
}

/** Parses `git diff --name-status -z` output (NUL-separated, so no path is quoted). */
function entries(nameStatus: string): Entry[] {
  const fields = nameStatus.split("\0");
  const parsed: Entry[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const size = fields[i].startsWith("R") ? 2 : 1;
    parsed.push({ status: fields[i], paths: fields.slice(i + 1, i + 1 + size) });
    i += 1 + size;
  }
  return parsed;
}

/**
 * The PR diff's entries that change a protected base file (every status but added counts), or that
 * add a workflow, by any status.
 */
export function protectedChanges(prDiff: string): Entry[] {
  return entries(prDiff).filter(
    ({ status, paths }) =>
      (status !== "A" && isProtected(paths[0])) || paths.some((path) => WORKFLOWS.test(path)),
  );
}

/**
 * The protected changes a push touched, by base path, given the push's own diff; null (a
 * force-push, whose old head may be gone) counts them all. Only paths the PR changes count, so a
 * push that merges the base branch in doesn't reset approval for the base branch's own edits.
 */
export function pushedChanges(changes: Entry[], pushDiff: string | null): string[] {
  const touched = new Set(pushDiff === null ? null : entries(pushDiff).flatMap((e) => e.paths));
  return changes
    .filter((change) => pushDiff === null || change.paths.some((path) => touched.has(path)))
    .map((change) => change.paths[0]);
}

export interface Verdict {
  pass: boolean;
  removeLabel: boolean;
  message: string;
}

/** The guard's verdict, from the protected files the PR and its latest push change. */
export function judge(changed: string[], pushed: string[], approved: boolean): Verdict {
  // JSON-quoted, so no file name can start a line with `::` and become a workflow command.
  const list = (paths: string[]) => paths.map((path) => `  ${JSON.stringify(path)}`).join("\n");
  if (changed.length === 0) {
    return { pass: true, removeLabel: false, message: "No existing tests or checks changed." };
  }
  if (!approved) {
    return {
      pass: false,
      removeLabel: false,
      message:
        `This PR changes existing tests or the checks that judge them:\n${list(changed)}\n` +
        `Review these changes, then add the ${APPROVAL_LABEL} label to pass this check.`,
    };
  }
  if (pushed.length > 0) {
    return {
      pass: false,
      removeLabel: true,
      message:
        `New commits changed these after the ${APPROVAL_LABEL} label was added:\n${list(pushed)}\n` +
        "The label was removed. Review the changes again, then add it back to pass this check.",
    };
  }
  return {
    pass: true,
    removeLabel: false,
    message: `This PR changes existing tests or checks, approved with the ${APPROVAL_LABEL} label:\n${list(changed)}`,
  };
}

const diff = (range: string) =>
  execFileSync("git", ["diff", "--name-status", "-z", "-M", range], { encoding: "utf8" });

/** Whether `before` is still an ancestor of `head`: false after a force-push, or if it's gone. */
function isAncestor(before: string, head: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", before, head], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/**
 * Judges a PR: `<base> <head>` are commits already fetched. Env: TESTS_APPROVED=true when the PR
 * has the label; BEFORE, the old head on a push (synchronize); PR and GH_TOKEN, to remove the label.
 */
async function main([base, head]: string[]): Promise<string> {
  if (!base || !head) throw new Error("usage: node scripts/test-guard.ts <base> <head>");
  const { BEFORE, PR, TESTS_APPROVED } = process.env;
  // Three dots: what the PR changed since it left the base branch, as GitHub shows it.
  const changes = protectedChanges(diff(`${base}...${head}`));
  const pushDiff = BEFORE ? (isAncestor(BEFORE, head) ? diff(`${BEFORE}..${head}`) : null) : "";
  const changed = changes.map((change) => change.paths[0]);
  const verdict = judge(changed, pushedChanges(changes, pushDiff), TESTS_APPROVED === "true");
  if (verdict.removeLabel) {
    const repo = process.env.GITHUB_REPOSITORY;
    await runGh()(["api", "-X", "DELETE", `repos/${repo}/issues/${PR}/labels/${APPROVAL_LABEL}`]);
  }
  if (!verdict.pass) throw new Error(verdict.message);
  return verdict.message;
}

if (import.meta.main) runCli(main);
