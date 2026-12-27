// Assembles a ReviewInput from GitHub and git, in plain code: the PR (through gh, `-R` on every
// repo-scoped call; `gh api`, which has no `-R`, names the repo in its path), CI's run for the head
// by workflow path, `test-guard`'s status, the ticket the PR closes, and a clean copy of the head.
// Everything read here is data for the reviewer, never instructions to the engine.
import { forRepo, type Gh, ticketLabels } from "../gh.ts";
import { neverStarted } from "./ci-end.ts";
import { withOutput } from "./ci-log.ts";
import { copyPr } from "./clone.ts";
import { withScreenshots } from "./facts.ts";
import { saidUnder } from "./markdown.ts";
import type { CiJob, CiResult, Criterion, ReviewInput, ReviewTicket } from "./port.ts";
import { shownFacts } from "./shown-files.ts";

/** The CI workflow, by path: a PR could add another workflow named "CI". */
export const CI_WORKFLOW = "ci.yml";

export interface PrView {
  number: number;
  title: string;
  body: string;
  baseRefName: string;
  baseRefOid: string;
  headRefOid: string;
  state: string;
  /** `CONFLICTING` when it can't merge: GitHub then runs no CI on it. */
  mergeable?: string;
}

export const PR_FIELDS = "number,title,body,baseRefName,baseRefOid,headRefOid,state,mergeable";

export async function viewPr(gh: Gh, repo: string, pr: number): Promise<PrView> {
  return JSON.parse(await forRepo(gh, repo)(["pr", "view", String(pr), "--json", PR_FIELDS]));
}

/** Markdown sections by heading (`##` or `###`), each with its HTML comments removed, trimmed. */
export function sections(body: string, level: "##" | "###"): Map<string, string> {
  const found = new Map<string, string>();
  const parts = body
    .replace(/\r\n?/g, "\n")
    .split(new RegExp(`^${level} `, "m"))
    .slice(1);
  for (const part of parts) {
    const [heading = "", ...rest] = part.split("\n");
    found.set(
      heading.trim(),
      rest
        .join("\n")
        .replace(/<!--[\s\S]*?-->/g, "")
        .trim(),
    );
  }
  return found;
}

/**
 * The done criteria in a ticket's "Done criteria" section, numbered C1, C2, ... in order: each
 * checklist item (`- [ ]` or `- [x]`) with the indented lines under it.
 */
export function parseCriteria(section: string): Criterion[] {
  const items: string[] = [];
  for (const line of section.split("\n")) {
    const item = /^[-*] \[[ xX]\] (.*)$/.exec(line);
    if (item) items.push(item[1] ?? "");
    else if (items.length && /^\s+\S/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items.map((text, i) => ({ id: `C${i + 1}`, text }));
}

/** The issue a PR body closes (`Closes #12`, `fixes #12`, `resolves #12`), or null. */
export function closedIssue(body: string): number | null {
  const match = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?) #(\d+)\b/i.exec(body);
  return match ? Number(match[1]) : null;
}

interface IssueView {
  number: number;
  title: string;
  body: string;
  labels: { name: string }[];
}

/** A ticket's facts with the body to judge it by. */
export type TicketText = Pick<ReviewTicket, "number" | "title" | "type" | "risk" | "size"> & {
  body: string;
  /** What an earlier check found in this work, or a part of it, that isn't known to be put right, each quoted already. */
  found?: readonly Found[];
};

export interface Found {
  /** What it looked at, as "part 1 of attempt 2": a run's numbers begin at 1 again. */
  part: string;
  why: string;
}

/** What iStack asks of each: a line of its own, so that the answer has to say. */
const isRight = ({ part }: Found) =>
  `Everything an earlier check found in ${part}, quoted under "Found before", is put right, or isn't in this work.`;

/** The section of a ticket's text that holds what the user answered while it was built. */
export const ANSWERED = "Answered since";

/** The ticket as a review is given it: its body's sections, its done criteria numbered. */
export function reviewTicket({ body, found = [], ...facts }: TicketText): ReviewTicket {
  const parts = sections(body, "###");
  const asked = parseCriteria(parts.get("Done criteria") ?? "");
  const own = found.map((one, i) => {
    return { id: `C${asked.length + i + 1}`, text: isRight(one), own: true as const };
  });
  return {
    ...facts,
    goal: parts.get("Goal") ?? "",
    why: parts.get("Why") ?? "",
    scope: parts.get("Scope") ?? parts.get("Limits") ?? "",
    decisions: parts.get("Decisions already made"),
    known: saidUnder(body, "Already known") ?? undefined,
    answered: parts.get(ANSWERED),
    wanted: saidUnder(body, "Proof wanted") ?? undefined,
    ...(found.length && {
      found: found.map(({ part, why }) => `In ${part}:\n\n${why}`).join("\n\n"),
    }),
    criteria: [...asked, ...own],
  };
}

/**
 * The ticket the PR closes, read from its issue as it is now; null when it closes none. Only for
 * `pnpm review` on any PR: the conductor gives the ticket it ran, as the user approved it.
 */
export async function readTicket(gh: Gh, repo: string, body: string): Promise<ReviewTicket | null> {
  const number = closedIssue(body);
  if (number === null) return null;
  const args = ["issue", "view", String(number), "--json", "number,title,body,labels"];
  const issue = JSON.parse(await forRepo(gh, repo)(args)) as IssueView;
  return reviewTicket({
    number: issue.number,
    title: issue.title,
    body: issue.body ?? "",
    ...ticketLabels(issue.labels),
  });
}

interface RunListed {
  databaseId: number;
  status: string;
  conclusion: string | null;
  createdAt: string;
}

interface JobViewed {
  databaseId: number;
  name: string;
  conclusion: string | null;
  steps?: { number: number; name: string; conclusion: string | null }[];
}

/** CI's latest run of CI_WORKFLOW on `head`, with its jobs and steps; see CiResult. */
export async function readCi(gh: Gh, repo: string, head: string): Promise<CiResult> {
  const rgh = forRepo(gh, repo);
  const list = ["run", "list", "--workflow", CI_WORKFLOW, "--commit", head, "--limit", "20"];
  const fields = ["--json", "databaseId,status,conclusion,createdAt"];
  const runs = JSON.parse(await rgh([...list, ...fields])) as RunListed[];
  const run = runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  if (!run) return { state: "missing", runId: null, conclusion: null, jobs: [] };
  const viewed = JSON.parse(await rgh(["run", "view", String(run.databaseId), "--json", "jobs"]));
  const jobs: CiJob[] = (viewed.jobs as JobViewed[]).map((job) => ({
    id: job.databaseId,
    name: job.name,
    conclusion: job.conclusion || null,
    steps: (job.steps ?? []).map(({ number, name, conclusion }) => ({ number, name, conclusion })),
  }));
  // Cancelled (by a newer push, or by hand) says nothing of the code: it hasn't finished.
  const done = run.status === "completed" && run.conclusion !== "cancelled";
  const failed = neverStarted(jobs) ? "unstarted" : "red";
  const state = !done ? "pending" : run.conclusion === "success" ? "green" : failed;
  return { state, runId: run.databaseId, conclusion: run.conclusion || null, jobs };
}

/** `test-guard`'s state on `head` (`success`, `failure`, `pending`, `error`), or null when none. */
export async function readTestGuard(gh: Gh, repo: string, head: string): Promise<string | null> {
  const status = JSON.parse(await gh(["api", `repos/${repo}/commits/${head}/status`]));
  const guard = (status.statuses as { context: string; state: string }[]).find(
    (one) => one.context === "test-guard",
  );
  return guard?.state ?? null;
}

/** What a PR's body claims, by its sections. */
export function proofClaims(body: string): ReviewInput["proof"]["claims"] {
  const claims = sections(body, "##");
  return {
    criteria: claims.get("Done criteria and proof") ?? null,
    testChanges: claims.get("Test changes") ?? null,
  };
}

export interface GatherRequest {
  gh: Gh;
  repo: string;
  pr: number;
  /** An empty folder the copy of the PR goes in; the caller removes it after. */
  dir: string;
  /** Where git fetches the PR from; GitHub by default. */
  url?: string;
  env: NodeJS.ProcessEnv;
  transcript: string | null;
  /** The ticket to judge by, with the body the user approved; else the issue the PR closes. */
  ticket?: TicketText;
  /** The files kept of what the ticket's runs showed (keptFiles); left out when that isn't known. */
  kept?: string[];
  /** The kinds of mistake found in the repo before; none where nobody kept them, as in `pnpm review`. */
  kinds: string[];
  signal: AbortSignal;
}

/** Everything the review is given, read now from GitHub and git. */
export async function gatherInput(request: GatherRequest): Promise<ReviewInput> {
  const { gh, repo, pr: number } = request;
  const pr = await viewPr(gh, repo, number);
  if (pr.state !== "OPEN") throw new Error(`PR #${number} is ${pr.state.toLowerCase()}, not open`);
  const head = pr.headRefOid;
  const [ticket, ci, testGuard] = await Promise.all([
    request.ticket ? reviewTicket(request.ticket) : readTicket(gh, repo, pr.body),
    readCi(gh, repo, head).then((read) => withOutput(gh, repo, read)),
    readTestGuard(gh, repo, head),
  ]);
  const url = request.url ?? `https://github.com/${repo}.git`;
  const defaultBranch = (await gh(["api", `repos/${repo}`, "--jq", ".default_branch"])).trim();
  const copy = await copyPr({
    url,
    pr: number,
    baseRef: pr.baseRefName,
    defaultBranch,
    head,
    dir: request.dir,
    env: request.env,
    both: true,
  });
  const kept = ticket?.wanted ? request.kept : undefined;
  const pictures = async () => {
    const shots =
      ci.runId === null ? null : await withScreenshots(gh, repo, ci.runId, (one) => one);
    return shots && "files" in shots ? shots.files : [];
  };
  const shown =
    kept && (await shownFacts(pr.body, kept, [copy.clone, copy.before ?? copy.clone], pictures));
  return {
    pr: {
      ...{ repo, number, title: pr.title, body: pr.body, baseRef: pr.baseRefName },
      ...{ base: copy.mergeBase, head, diff: copy.diff, clone: copy.clone, changed: copy.changed },
      ...{ before: copy.before, unsafePackages: copy.unsafePackages },
      ownTool: copy.ownTool,
    },
    ticket,
    proof: {
      ci,
      testGuard,
      claims: proofClaims(pr.body),
      ...(shown && { shown }),
    },
    transcript: request.transcript,
    rules: copy.rules,
    kinds: request.kinds,
    signal: request.signal,
  };
}
