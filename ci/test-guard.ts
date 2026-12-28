// The test-change guard, Layer 5's anti-gaming hook: a PR that modifies, renames or deletes a
// protected file on the base branch (a test, a check that judges the tests, or a rule that limits
// or judges the agents) fails until the user adds the tests-approved label. So does one that adds a
// line that can silence a check (`biome-ignore`, `@ts-ignore`), in any file but Markdown, a link, or
// code that lint, the types or the duplicate check pass over. Added files pass freely otherwise, except a few
// that could fake a check. Approval is tied to a commit: the head
// the PR had when a person last added the label, worked out afresh on every run from the label events
// and the trigger's runs. The PR passes only while nothing protected changes after that commit. The bot
// notes the approved head in a comment for people to read; the guard never reads it back, since
// any workflow can post as the bot.
//
// One change needs no label, by the user's decision of 2026-12-23 (docs/plans/istack-plus-pstack.md): the
// exact undo of one merge that broke the base branch (`undoOfBroken`).
//
// `.github/workflows/test-guard.yml` runs this from the default branch (`ci/run-test-guard.ts`)
// after each run of the PR-side trigger workflow, and reports a `test-guard` commit status on the
// PR's head. The trigger runs the PR's own copy, so nothing from it is trusted beyond the run's
// identity (workflow path, commit, repository); everything else is read live from the API, and the
// PR's commits are only ever read as data (`git diff`, `diff-tree`, `rev-list`), never checked out or run.
import { blame, everSince, type Get } from "./broke-main.ts";
import { isProse, leavesChecks, silencersIn, TESTS } from "./check-files.ts";
import { undoneMerge } from "./exact-undo.ts";
import {
  BOT,
  type GitHub,
  openPulls,
  type Run as PrRun,
  type Pull,
  type Site,
  skipReason,
} from "./proof-comment.ts";

export const APPROVAL_LABEL = "tests-approved";
/** How the status of a PR the user approved begins, which the engine reads too. */
export const APPROVED = "Approved by the user at";
/** The commit status the guard reports, which a ruleset can require. */
export const CONTEXT = "test-guard";
/** The PR-side workflow whose runs start the guard. `workflow_run` matches by name; this by path. */
export const TRIGGER_WORKFLOW = ".github/workflows/test-guard-trigger.yml";

const APPROVAL = /^<!-- test-guard approved ([0-9a-f]{40}) -->/;

/** All of `.github/` (workflows, actions, who reviews, what bots may open), ignore rules, what git and
 * GitHub show of a file (`.gitattributes`), test, lint and type settings (in any folder and repo: the nearest
 * one counts, and a new `vitest.config.ts` takes the place of `vite.config.ts`), packages committed as files (a script in `ci/` would load those first) and any new script in
 * `ci/` could fake or switch off a check, and every later agent follows the review rules, `CLAUDE.md`,
 * `.mcp.json` and what is in `.claude/`, so even adding one needs approval. */
const ALWAYS = [
  /^\.github\//,
  /(^|\/)\.(git)?ignore$/,
  /(^|\/)\.gitattributes$/,
  /(^|\/)\.?biome\.jsonc?$/,
  /(^|\/)(vitest|jest|playwright|cypress|biome|eslint)[.-][^/]*([cC]onfig|[sS]etup|workspace|preset|shared)[^/]*(?<!\.mdx?)$/,
  /(^|\/)(setup-?tests?|global-?(setup|teardown))\.[cm]?[jt]sx?$/i,
  /(^|\/)\.(eslint|jest|vitest)(rc|ignore)[^/]*$/,
  /(^|\/)(ts|js)config[^/]*\.json$/,
  /^\.claude\//,
  /(^|\/)CLAUDE(\.local)?\.md$/,
  /(^|\/)\.mcp\.json$/,
  /^\.node-version$/,
  /^REVIEW\.md$/,
  /(^|\/)node_modules(\/|$)/,
  /^ci\/(?!test\/)/,
  /^pnpm-workspace\.yaml$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.pnpmfile\.[cm]?js$/,
];

/**
 * Protected: tests (`TESTS`, `test-*.sh`, `test-support/`) and what judges them: every `package.json`, the review rules, the fast-test hook,
 * the CI scripts in `ci/` (this guard, the new-tests check and the proof comment), and everything
 * in ALWAYS. Also what sets the limits on agents and judges their work: `AGENTS.md`, the registry,
 * the prices the daily limit is counted in, the risk rules, the checking agents' own, the code that reads those or asks GitHub for another
 * repo's, counts what is spent, pauses work at the limit, runs a worker (here or in the cloud), scans for secrets, asks for and keeps the evidence of
 * its work, decides on a review, a verdict, a merge, its undo, autopilot or a yes on a call, and shows the user what a change does
 * to the checks, the reviewer, the sandbox a pull request is tried in on the user's Mac and what picks it, and what
 * proves a change in the real app: iStack's skill, and the tool every other repo gets. And what joins the parts of a
 * ticket that were built side by side.
 * `pnpm-lock.yaml` is left out, since ordinary updates touch it: a known gap (docs/architecture.md).
 */
const PROTECTED = [
  ...TESTS,
  /(^|\/)__snapshots__\//,
  /(^|\/)test-[^/]*\.sh$/,
  /^test-support\//,
  /^\.jscpd\.json$/,
  /(^|\/)package\.json$/,
  /^ci\//,
  /^\.istack\/(agents|prices|risk)\.yaml$/,
  /^AGENTS\.md$/,
  /^engine\/src\/(gh|kept-places|lines|other-repos|private-names|registry|repo-work|repos|which-repo|work-skills|wrong-with)\.ts$/,
  /^app\/src\/(reach|which|window\/(frame|repos|second-click))\.ts$/,
  /^engine\/src\/conductor\/(asks|autopilot[^/]*|awake|branch-files|browser|call-yes|clashes|claude-worker|cloud-[^/]*|copies-tool|check-limit|check-lines|day-spend|dispatch|dispute|evidence[^/]*|group|isolation|latest|left-out|live-spend|main-checks|merge-rows|merges|named-tests|no-checks|okayed-tests|outside-review(?:-rows)?|package-desk|pause|piece[^/]*|planted[^/]*|pr-waits|preinstall|proof-(?:brief|desk)|prove-tool|put-back|questions|retest-rows|review-judge|review-rows|reviews|risk|secrets|settled|skill-edit|switched-off(?:-rows)?|trivial(?:-rows)?|turns|undo|undo-git|undo-words|verdict|wanted-proof)\.ts$/,
  /^engine\/src\/review\//,
  /^engine\/src\/pstack\//,
  /^engine\/src\/try\/(add-package|lock|packages|registry-lock|web-app)\.ts$/,
  /^engine\/src\/prove\//,
  /^engine\/src\/copies\//,
  ...ALWAYS,
];

const matches = (patterns: RegExp[], path: string) => patterns.some((p) => p.test(path));

/** One `git diff --name-status` entry: a rename or copy carries the base path, then the new one. */
interface Entry {
  status: string;
  /** What the file is in the PR, by git's mode; only `--raw` says it. */
  mode?: string;
  paths: string[];
}

/** Parses `git diff -z` output, `--name-status` or `--raw` (NUL-separated, so no path is quoted). */
function entries(diff: string): Entry[] {
  const fields = diff.split("\0");
  const parsed: Entry[] = [];
  for (let i = 0; i + 1 < fields.length; ) {
    // `--raw` has ":<old mode> <new mode> <old blob> <new blob> " before the status.
    const about = fields[i].split(" ");
    const status = about.at(-1) ?? "";
    const size = /^[RC]/.test(status) ? 2 : 1;
    parsed.push({ status, mode: about[1], paths: fields.slice(i + 1, i + 1 + size) });
    i += 1 + size;
  }
  return parsed;
}

/** A path as a disk that ignores case sees it, as a Mac's does. */
const folded = (path: string) => path.normalize("NFC").toLowerCase();

const ASCII = /^[\x20-\x7e]*$/;

/**
 * Whether a new path would take a protected file's place on such a disk: it is one of PROTECTED but
 * for its case, whatever else it is, or a protected file of the base (`baseFiles`) but for its case. A Mac folds more
 * letters than this can (a long s is an s there), so any new path beyond plain ASCII counts too.
 */
function takesPlace(path: string, baseFiles: string[]): boolean {
  if (!ASCII.test(path)) return true;
  if (baseFiles.some((file) => file !== path && folded(file) === folded(path)))
    return PROTECTED.some((pattern) => new RegExp(pattern, "i").test(path));
  return PROTECTED.some((p) => !p.test(path) && new RegExp(p, "i").test(path));
}

/**
 * The PR diff's entries that change a protected base file (every status but added, and copies,
 * which leave the base file as it was), that bring in a file from ALWAYS, by any status, or that
 * bring in one a protected file differs from only in case or that isn't plain ASCII. A caller that can't list the base's
 * files misses only the last kind in folders where new files are free, such as `test/`.
 */
export function protectedChanges(prDiff: string, baseFiles: string[] = []): Entry[] {
  return entries(prDiff).filter(
    ({ status, paths }) =>
      (!/^[AC]/.test(status) && matches(PROTECTED, paths[0])) ||
      paths.some((path) => matches(ALWAYS, path)) ||
      (/^[ACR]/.test(status) && takesPlace(paths.at(-1) ?? "", baseFiles)),
  );
}

/**
 * The other entries of the PR's diff that add a line that can silence a check, outside Markdown while no
 * link can lead to it (`linked`), or take out one that ended that. `diffOf` gives the diff of an entry's
 * files. One that was Markdown until now is read whole: what silenced nothing there may now.
 */
export function silencing(
  prDiff: string,
  known: Entry[],
  diffOf: (paths: string[]) => string,
  linked = false,
) {
  return others(prDiff, known).filter(({ status, paths }) => {
    const now = paths.at(-1) ?? "";
    if (status === "D" || (isProse(now) && !linked)) return false;
    return silencersIn(diffOf(isProse(paths[0]) ? [now] : paths)).length > 0;
  });
}

const isLink = ({ mode }: Entry) => mode === "120000";

/**
 * The other entries that bring in a link, by `git diff --raw -z`. All there is to read of one is where it
 * leads, while a check reads what is there: a silencer in Markdown, say, which is free until a link gives
 * it the name of code.
 */
export const links = (rawDiff: string, known: Entry[]): Entry[] =>
  others(rawDiff, known).filter(isLink);

/** Whether a commit has any link in it. */
const hasLinks = (git: Git, commit: string) =>
  /(?:^|\0)120000 /.test(git(["ls-tree", "-r", "-z", commit]));

/** The other entries that put code where lint, the types or the duplicate check pass over it. */
export const unwatched = (prDiff: string, known: Entry[], isOwn = true): Entry[] =>
  others(prDiff, known).filter(
    ({ status, paths }) =>
      /^[ACR]/.test(status) &&
      leavesChecks(paths.at(-1) ?? "", status.startsWith("R") ? paths[0] : undefined, isOwn),
  );

/** A diff's entries less those of files in `known`. */
function others(diff: string, known: Entry[]): Entry[] {
  const guarded = new Set(known.map(({ paths }) => paths[0]));
  return entries(diff).filter(({ paths }) => !guarded.has(paths[0]));
}

/**
 * The protected changes a later diff touched, by base path (or a rename's new path). A link is touched by
 * any change at all: what it leads to is its content to whatever reads it, and where that is isn't worked
 * out here.
 */
export function touchedChanges(changes: Entry[], sinceApproval: string): string[] {
  const touched = entries(sinceApproval).flatMap((entry) => entry.paths);
  return changes
    .filter(
      (change) =>
        (isLink(change) && touched.length > 0) ||
        change.paths.some((path) => touched.includes(path)),
    )
    .map((change) => change.paths[0]);
}

export interface Comment {
  user: { login: string } | null;
  body?: string;
  created_at: string;
}

/** The note the bot posts on the head the user approved: for people only, never trusted. */
export function approvalComment(sha: string): string {
  return (
    `<!-- test-guard approved ${sha} -->\n` +
    `The user approved this PR's changes to tests and checks as of ${sha}. A later change to ` +
    `them removes the ${APPROVAL_LABEL} label.`
  );
}

/** The latest approval the bot noted, and when; anyone else's comment doesn't count. Used only to
 * avoid repeating the note: the guard works the approval out afresh with `headToApprove`. */
export function latestApproval(comments: Comment[]): { sha: string; at: string } | null {
  const approvals = comments.flatMap((comment) => {
    const sha = comment.user?.login === BOT ? APPROVAL.exec(comment.body ?? "")?.[1] : undefined;
    return sha ? [{ sha, at: comment.created_at }] : [];
  });
  return approvals.at(-1) ?? null;
}

export interface LabelEvent {
  event: string;
  label?: { name: string };
  actor?: { type: string } | null;
  created_at: string;
}

export interface TriggerRun {
  head_sha: string;
  created_at: string;
}

/**
 * The approved head: the one the PR had when the label last went on, from the latest trigger run
 * started before then. Only a person's label approves; a workflow's token can add labels too, so
 * a label a bot added approves nothing. Times are whole seconds, so a push in the same second as
 * the label counts as after it (the safe side: the older head is approved, and the push is judged
 * against it). Null when no person added the label, or no earlier run says which head they saw.
 */
export function headToApprove(events: LabelEvent[], runs: TriggerRun[]): string | null {
  const labelled = events
    .filter((e) => e.event === "labeled" && e.label?.name === APPROVAL_LABEL)
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .at(-1);
  if (labelled?.actor?.type !== "User") return null;
  const before = runs.filter((run) => run.created_at < labelled.created_at);
  return before.sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1)?.head_sha ?? null;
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
      return `The ${APPROVAL_LABEL} label is on, but the guard can't tell which commit a person approved.`;
    case "rewritten":
      return `The approved commit ${approval.sha} is no longer in this PR's history.`;
    case "changed":
      return `New commits changed these since ${approval.sha} was approved:\n${list(approval.since)}`;
    default:
      return null;
  }
}

/** What a PR brings in that needs the label though it changes no existing test or check, by its paths. */
export interface Brought {
  silencers?: string[];
  links?: string[];
  unwatched?: string[];
}

/** The guard's verdict, from the protected files the PR changes, what else it brings in, and its live
 * approval. */
export function judge(changed: string[], approval: Approval, brought: Brought = {}): Verdict {
  const { silencers = [], links = [], unwatched = [] } = brought;
  const changes = (
    [
      ["This PR changes existing tests or the checks that judge them", changed],
      [
        "This PR adds lines that can silence a check (biome-ignore, @ts-ignore and the like), or takes out the end of one",
        silencers,
      ],
      [
        "This PR adds links, and what a link leads to can be more than it shows, so any later commit ends a yes to it",
        links,
      ],
      ["This PR adds code that lint, the types or the duplicate check pass over", unwatched],
    ] as const
  )
    .filter(([, paths]) => paths.length > 0)
    .map(([what, paths]) => `${what}:\n${list([...paths])}`)
    .join("\n");
  if (!changes) {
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
  return { pass: true, removeLabel: false, message: `${changes}\n${APPROVED} ${sha}.` };
}

/** Removes the label; one that's already gone counts as removed. */
export async function removeLabel(github: GitHub, issue: string): Promise<void> {
  try {
    await github.send("DELETE", `${issue}/labels/${APPROVAL_LABEL}`);
  } catch (error) {
    if (!/HTTP 404$/.test((error as Error).message)) throw error;
  }
}

/** Runs git in the guard's checkout and returns its output; injected so tests use a temp repo. */
export type Git = (args: string[]) => string;

/** A run of the trigger workflow, as the API lists it. */
type Run = PrRun & TriggerRun & { pull_requests: { number: number }[] };

/** Every page of a GitHub list (100 a page); `key` picks the list out of a wrapping object. */
async function pages<T>(github: GitHub, path: string, key?: string): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const body = await github.get<unknown>(
      `${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`,
    );
    const batch = (key ? (body as Record<string, T[]>)[key] : body) as T[];
    all.push(...batch);
    if (batch.length < 100) return all;
  }
}

/** The PR's live approval, worked out afresh from who added the label and when. */
async function readApproval(
  github: GitHub,
  repo: string,
  pull: Pull,
  diff: (range: string) => string,
  isAncestor: (sha: string) => boolean,
  changes: Entry[],
): Promise<Approval> {
  const issue = `/repos/${repo}/issues/${pull.number}`;
  const labels = await pages<{ name: string }>(github, `${issue}/labels`);
  if (!labels.some((label) => label.name === APPROVAL_LABEL)) return { kind: "unlabeled" };
  const events = await pages<LabelEvent>(github, `${issue}/events`);
  const branch = encodeURIComponent(pull.head.ref);
  const runs = (
    await pages<Run>(
      github,
      `/repos/${repo}/actions/workflows/${TRIGGER_WORKFLOW.split("/").pop()}/runs?event=pull_request&branch=${branch}`,
      "workflow_runs",
    )
  ).filter(
    (run) =>
      !skipReason(run, repo, TRIGGER_WORKFLOW) &&
      run.pull_requests.some((p) => p.number === pull.number),
  );
  const sha = headToApprove(events, runs);
  if (!sha) return { kind: "unrecorded" };
  const comments = await pages<Comment>(github, `${issue}/comments`);
  if (latestApproval(comments)?.sha !== sha)
    await github.send("POST", `${issue}/comments`, { body: approvalComment(sha) });
  if (!isAncestor(sha)) return { kind: "rewritten", sha };
  const since = touchedChanges(changes, diff(`${sha}..${pull.head.sha}`));
  return since.length > 0 ? { kind: "changed", sha, since } : { kind: "current", sha };
}

/** The names these files have in the PR. */
const namesOf = (changes: Entry[]) => changes.map((change) => change.paths.at(-1) ?? "");

/**
 * The merge that the PR undoes exactly, if it is what broke the base branch (`blame`, the engine's rule too)
 * and that branch's newest commit still fails; else null. Worked out from commits, and GitHub's own runs on
 * the base's, never from what the PR says. What can't be worked out is null.
 */
async function undoOfBroken(
  github: GitHub,
  repo: string,
  { base, head }: Pull,
  git: Git,
): Promise<string | null> {
  const branch = base.ref;
  const get: Get = (path) => github.get(`/repos/${repo}/${path}`);
  try {
    const tip = git(["rev-parse", "--verify", `refs/remotes/origin/${branch}^{commit}`]).trim();
    const merge = await undoneMerge(git, tip, head.sha);
    if (!merge || (await blame(get, { sha: merge, branch })).verdict !== "broke") return null;
    return (await everSince(get, { merge, tip, branch })).state === "failed" ? merge : null;
  } catch {
    return null;
  }
}

/** The repo being judged, and whether it is iStack's own, whose lint and types look in known folders. */
interface Judged {
  repo: string;
  isOwn: boolean;
}

/** Judges one PR at its head, removing the label if its approval no longer holds. */
async function judgePull(
  github: GitHub,
  { repo, isOwn }: Judged,
  pull: Pull,
  git: Git,
): Promise<Verdict> {
  const head = pull.head.sha;
  // The PR's commits, as data only; `refs/pull/<n>/head` is how GitHub serves any PR's head.
  git(["fetch", "--no-tags", "origin", `refs/pull/${pull.number}/head`]);
  const diff = (range: string) => git(["diff", "--name-status", "-z", "-M", range]);
  const isAncestor = (ancestor: string) => {
    try {
      git(["merge-base", "--is-ancestor", ancestor, head]);
      return true;
    } catch {
      return false;
    }
  };
  // Three dots: what the PR changed since it left its base branch, as GitHub shows it.
  const base = `refs/remotes/origin/${pull.base.ref}`;
  const baseFiles = git(["ls-tree", "-r", "-z", "--name-only", base]).split("\0");
  const range = `${base}...${head}`;
  const changed = protectedChanges(diff(range), baseFiles);
  // Shown whatever git takes the file for: a binary one, or what an attribute says of it.
  const shown = ["diff", "-U0", "-M", "--text", "--no-ext-diff", "--no-textconv", range, "--"];
  const raw = git(["diff", "--raw", "-z", "-M", range]);
  const silencers = silencing(
    diff(range),
    changed,
    (paths) => git(["--literal-pathspecs", ...shown, ...paths]),
    hasLinks(git, head),
  );
  const linked = links(raw, changed);
  const away = unwatched(diff(range), changed, isOwn);
  // Each link the PR brings, also in place of a test, which the first list tells only as changed.
  const changes = [...changed, ...silencers, ...links(raw, []), ...away];
  const undone = changes.length > 0 ? await undoOfBroken(github, repo, pull, git) : null;
  if (undone) {
    const message = `It only undoes ${undone}, which broke ${pull.base.ref}: no label needed.`;
    return { pass: true, removeLabel: false, message };
  }
  const approval: Approval =
    changes.length > 0
      ? await readApproval(github, repo, pull, diff, isAncestor, changes)
      : { kind: "unlabeled" };
  const verdict = judge(
    changed.map((change) => change.paths[0]),
    approval,
    { silencers: namesOf(silencers), links: namesOf(linked), unwatched: namesOf(away) },
  );
  if (verdict.removeLabel) await removeLabel(github, `/repos/${repo}/issues/${pull.number}`);
  return verdict;
}

/**
 * Judges every open PR on `head` and reports one `test-guard` status on it. A status belongs to
 * the commit, not the PR, so it fails if any of them fails: a branch opened against both its
 * parent and main can't pass into main on the parent PR's verdict.
 */
async function guardHead(
  github: GitHub,
  judged: Judged,
  head: string,
  git: Git,
  runUrl?: string,
): Promise<string> {
  const { repo } = judged;
  const pulls = (await openPulls(github, repo, head)).filter((pull) => pull.head.sha === head);
  const status = (state: string, description: string) =>
    github.send("POST", `/repos/${repo}/statuses/${head}`, {
      state,
      context: CONTEXT,
      description: description.slice(0, 140),
      ...(runUrl ? { target_url: runUrl } : {}),
    });
  await status("pending", "Checking for changes to existing tests and checks.");
  try {
    const verdicts = [];
    for (const pull of pulls)
      verdicts.push({ pull, ...(await judgePull(github, judged, pull, git)) });
    const failed = verdicts.find((verdict) => !verdict.pass);
    const shown = failed ?? verdicts[0];
    const prefix = verdicts.length > 1 && shown ? `PR #${shown.pull.number}: ` : "";
    await status(
      failed ? "failure" : "success",
      prefix + (shown?.message.split("\n").at(-1) ?? ""),
    );
    return verdicts
      .map((v) => `PR #${v.pull.number} at ${head}: ${v.pass ? "pass" : "fail"}.\n${v.message}`)
      .join("\n\n");
  } catch (error) {
    // Report the guard's own failure, even if posting the error status fails too.
    await status("error", `The guard failed: ${(error as Error).message}`).catch(() => {});
    throw error;
  }
}

/**
 * Judges the open PRs that contain the trigger run's commit, each at its current head, and reports
 * a `test-guard` status on each head; returns the log. Judging the current head rather than the
 * run's means a run that waited behind others still checks what the PR is now, so no head is left
 * without a verdict when the concurrency group drops a newer run. `runUrl` links each status to
 * this guard run's log; `isOwn` is false where these scripts judge a repo that isn't iStack's.
 */
export async function runGuard(
  github: GitHub,
  site: Site,
  runId: number,
  git: Git,
  runUrl?: string,
  isOwn = true,
): Promise<string> {
  const { repo } = site;
  const run = await github.get<Run>(`/repos/${repo}/actions/runs/${runId}`);
  const skip = skipReason(run, repo, TRIGGER_WORKFLOW);
  if (skip) return `Skipped: ${skip}.`;
  const heads = [...new Set((await openPulls(github, repo, run.head_sha)).map((p) => p.head.sha))];
  if (heads.length === 0) return `Skipped: no open PR from ${repo} contains ${run.head_sha}.`;
  const logs = [];
  for (const head of heads) logs.push(await guardHead(github, { repo, isOwn }, head, git, runUrl));
  return logs.join("\n\n");
}
