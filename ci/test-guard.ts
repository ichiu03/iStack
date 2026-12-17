// The test-change guard, Layer 5's anti-gaming hook: a PR that modifies, renames or deletes a
// protected file on the base branch (a test, or a check that judges the tests) fails until the user
// adds the tests-approved label. Added files pass freely, except a few that could fake a check.
// Approval is tied to a commit: when the label is added, the guard's bot records the PR's head in
// a comment, and the PR passes only while nothing protected has changed since that commit.
// `.github/workflows/test-guard.yml` runs the base branch's copy of this script; it only reads the
// PR's commits with git, never runs them.
import { execFileSync } from "node:child_process";
import { runCli } from "../engine/src/cli-run.ts";
import { type Gh, runGh } from "../engine/src/gh.ts";
// The guard's bot. Agents act with the user's login, so they can't post as it.
import { BOT } from "./proof-comment.ts";

export const APPROVAL_LABEL = "tests-approved";

const APPROVAL = /^<!-- test-guard approved ([0-9a-f]{40}) -->/;

/** Workflows, actions, ignore rules and tool settings could fake or switch off a check, so even
 * adding one needs approval. */
const ALWAYS = [
  /^\.github\/(workflows|actions)\//,
  /(^|\/)\.gitignore$/,
  /(^|\/)biome\.jsonc?$/,
  /^\.claude\/settings(\.local)?\.json$/,
  /^\.node-version$/,
];

/**
 * Protected: tests (`*.test.ts`, `e2e/`, `test/` folders, `test-*.sh`, `test-support/`) and what
 * judges them: test, lint and type config, `package.json`, the review rules, the fast-test hook,
 * the CI scripts (this guard and the proof comment) with the engine code they import, and
 * everything in ALWAYS.
 */
const PROTECTED = [
  /\.test\.ts$/,
  /(^|\/)(e2e|test)\//,
  /(^|\/)test-[^/]*\.sh$/,
  /^test-support\//,
  /^(vitest|playwright)\.config\.ts$/,
  /^(\.jscpd\.json|tsconfig[^/]*\.json|package\.json|REVIEW\.md)$/,
  /^\.claude\/hooks\/fast-tests\.sh$/,
  /^ci\//,
  /^engine\/src\/(cli-run|gh)\.ts$/,
  ...ALWAYS,
];

const matches = (patterns: RegExp[], path: string) => patterns.some((p) => p.test(path));

/** One `git diff --name-status` entry: a rename or copy carries the base path, then the new one. */
interface Entry {
  status: string;
  paths: string[];
}

/** Parses `git diff --name-status -z` output (NUL-separated, so no path is quoted). */
function entries(nameStatus: string): Entry[] {
  const fields = nameStatus.split("\0");
  const parsed: Entry[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    const size = /^[RC]/.test(fields[i]) ? 2 : 1;
    parsed.push({ status: fields[i], paths: fields.slice(i + 1, i + 1 + size) });
    i += 1 + size;
  }
  return parsed;
}

/**
 * The PR diff's entries that change a protected base file (every status but added, and copies,
 * which leave the base file as it was), or that bring in a file from ALWAYS, by any status.
 */
export function protectedChanges(prDiff: string): Entry[] {
  return entries(prDiff).filter(
    ({ status, paths }) =>
      (!/^[AC]/.test(status) && matches(PROTECTED, paths[0])) ||
      paths.some((path) => matches(ALWAYS, path)),
  );
}

/** The protected changes a later diff touched, by base path (or a rename's new path). */
export function touchedChanges(changes: Entry[], sinceApproval: string): string[] {
  const touched = new Set(entries(sinceApproval).flatMap((entry) => entry.paths));
  return changes
    .filter((change) => change.paths.some((path) => touched.has(path)))
    .map((change) => change.paths[0]);
}

export interface Comment {
  user: { login: string } | null;
  body: string;
}

/** The comment the bot posts when the user adds the label, recording the head they approved. */
export function approvalComment(sha: string): string {
  return (
    `<!-- test-guard approved ${sha} -->\n` +
    `The user approved this PR's changes to tests and checks as of ${sha}. A later change to ` +
    `them removes the ${APPROVAL_LABEL} label.`
  );
}

/** The latest head the bot recorded as approved; anyone else's comment doesn't count. */
export function approvedSha(comments: Comment[]): string | null {
  const shas = comments
    .filter((comment) => comment.user?.login === BOT)
    .map((comment) => APPROVAL.exec(comment.body)?.[1])
    .filter((sha) => sha !== undefined);
  return shas.at(-1) ?? null;
}

/** The PR's approval, read live: never from the event, which can be stale. */
export type Approval =
  | { kind: "unlabeled" }
  | { kind: "unrecorded" }
  | { kind: "rewritten"; sha: string }
  | { kind: "changed"; sha: string; since: string[] }
  | { kind: "current"; sha: string };

export interface Verdict {
  pass: boolean;
  removeLabel: boolean;
  message: string;
}

// JSON-quoted, so no file name can start a line with `::` and become a workflow command.
const list = (paths: string[]) => paths.map((path) => `  ${JSON.stringify(path)}`).join("\n");

/** Why a labelled PR's approval no longer holds, or null while it does. */
function staleBecause(approval: Approval): string | null {
  switch (approval.kind) {
    case "unrecorded":
      return `The ${APPROVAL_LABEL} label is on, but the guard has no approval recorded for it.`;
    case "rewritten":
      return `The approved commit ${approval.sha} is no longer in this PR's history.`;
    case "changed":
      return `New commits changed these since ${approval.sha} was approved:\n${list(approval.since)}`;
    default:
      return null;
  }
}

/** The guard's verdict, from the protected files the PR changes and its live approval. */
export function judge(changed: string[], approval: Approval): Verdict {
  const changes = `This PR changes existing tests or the checks that judge them:\n${list(changed)}`;
  if (changed.length === 0) {
    return { pass: true, removeLabel: false, message: "No existing tests or checks changed." };
  }
  if (approval.kind === "unlabeled") {
    const ask = `Review these changes, then add the ${APPROVAL_LABEL} label to pass this check.`;
    return { pass: false, removeLabel: false, message: `${changes}\n${ask}` };
  }
  const stale = staleBecause(approval);
  if (stale) {
    const again =
      "The label was removed. Review the changes, then add it again to pass this check.";
    return { pass: false, removeLabel: true, message: `${changes}\n${stale}\n${again}` };
  }
  const sha = approval.kind === "current" ? approval.sha : "";
  return { pass: true, removeLabel: false, message: `${changes}\nApproved by the user at ${sha}.` };
}

/** Removes the label; one that's already gone counts as removed. */
export async function removeLabel(gh: Gh, issue: string): Promise<void> {
  try {
    await gh(["api", "-X", "DELETE", `${issue}/labels/${APPROVAL_LABEL}`]);
  } catch (error) {
    if (!(error as Error).message.includes("(HTTP 404)")) throw error;
  }
}

const diff = (range: string) =>
  execFileSync("git", ["diff", "--name-status", "-z", "-M", range], { encoding: "utf8" });

/** Whether `sha` is in `head`'s history: false after a force-push dropped it. */
function isAncestor(sha: string, head: string): boolean {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", sha, head], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Every page of a GitHub list, through `gh api --paginate --slurp`. */
async function pages<T>(gh: Gh, path: string): Promise<T[]> {
  return (JSON.parse(await gh(["api", "--paginate", "--slurp", path])) as T[][]).flat();
}

async function readApproval(gh: Gh, issue: string, changes: Entry[], head: string) {
  const labels = await pages<{ name: string }>(gh, `${issue}/labels`);
  if (!labels.some((label) => label.name === APPROVAL_LABEL)) return { kind: "unlabeled" } as const;
  const sha = approvedSha(await pages<Comment>(gh, `${issue}/comments`));
  if (!sha) return { kind: "unrecorded" } as const;
  if (!isAncestor(sha, head)) return { kind: "rewritten", sha } as const;
  const since = touchedChanges(changes, diff(`${sha}..${head}`));
  return since.length > 0
    ? ({ kind: "changed", sha, since } as const)
    : ({ kind: "current", sha } as const);
}

/**
 * Judges a PR: `<base> <head>` are commits already fetched. Env: PR and GITHUB_REPOSITORY name the
 * PR; LABELED is the label a `labeled` event added; GH_TOKEN lets `gh` read and write the PR.
 */
async function main([base, head]: string[]): Promise<string> {
  if (!base || !head) throw new Error("usage: node ci/test-guard.ts <base> <head>");
  const { GITHUB_REPOSITORY, PR, LABELED } = process.env;
  const gh = runGh();
  const issue = `repos/${GITHUB_REPOSITORY}/issues/${PR}`;
  let recorded = "";
  if (LABELED === APPROVAL_LABEL) {
    await gh(["api", "-X", "POST", `${issue}/comments`, "-f", `body=${approvalComment(head)}`]);
    recorded = `Recorded the user's approval of ${head}.\n`;
  }
  // Three dots: what the PR changed since it left the base branch, as GitHub shows it.
  const changes = protectedChanges(diff(`${base}...${head}`));
  const approval: Approval =
    changes.length > 0 ? await readApproval(gh, issue, changes, head) : { kind: "unlabeled" };
  const verdict = judge(
    changes.map((change) => change.paths[0]),
    approval,
  );
  if (verdict.removeLabel) await removeLabel(gh, issue);
  if (!verdict.pass) throw new Error(recorded + verdict.message);
  return recorded + verdict.message;
}

if (import.meta.main) runCli(main);
