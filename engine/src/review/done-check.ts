// Layer 6's done check (docs/plans/reviewer-v1.md, section 4): plain code, no model. A PR is done,
// ready for the user, only when on its head commit CI and `test-guard` pass, every done criterion
// has proof or is shown as unproven, the review verdict (when there is one) is `ship` with no unmet
// criterion, and CI's proof comment is for that commit. A guard failing only for want of the
// user's `tests-approved` label still reaches the user, flagged. The verdict is read, never trusted
// for CI, the guard or the proof: those come from GitHub's own records.

import { BOT, type Job, MARKER, type Step } from "../../../ci/proof-comment.ts";
import type { CriterionEvidence, EvidencePage, Gate, Proof } from "../api.ts";
import type { PrFacts } from "./facts.ts";
import {
  type Criterion,
  markedInconclusive,
  matchRows,
  parseCriteria,
  parseGoal,
  proofRefs,
  proofRows,
  testChanges,
} from "./markdown.ts";
import type { ReviewResult } from "./verdict.ts";

/**
 * The endings of `ci/test-guard.ts`'s two failures that only the user's label can clear: never
 * labelled, and labelled at a commit protected changes have since moved past. engine/test keeps
 * them in step with the guard's own messages.
 */
const NO_VERDICT = "no review verdict yet";
const NEEDS_LABEL = /(?:add the tests-approved label|add it again) to pass this check\.$/;

/** The commands CI runs each kind of test file with; a test counts when that step passed. */
const RUNNERS = [
  { files: /\.test\.ts$|(?:^|\/)test-[\w-]+\.sh$/, command: "pnpm test" },
  { files: /\.spec\.ts$/, command: "pnpm e2e" },
];

/** Lengths PR text is cut to. */
const LINE = 300;
const BLOCK = 4000;

/**
 * Untrusted text as plain text: no control or bidi-override characters (a terminal escape or a
 * reversed line), cut to `max` characters. Newlines survive only in a block.
 */
export function plain(text: string, max = LINE, block = false): string {
  const banned = block
    ? /[^\P{Cc}\n]|[\u202a-\u202e\u2066-\u2069]/gu
    : /\p{Cc}|[\u202a-\u202e\u2066-\u2069]/gu;
  const clean = text.replace(banned, " ");
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

const short = (sha: string) => sha.slice(0, 7);

/** Links, built from the repo and IDs only. */
function links(repo: string, head: string) {
  const site = `https://github.com/${repo}`;
  return {
    pr: (n: number) => `${site}/pull/${n}`,
    issue: (n: number) => `${site}/issues/${n}`,
    run: (id: number) => `${site}/actions/runs/${id}`,
    step: (run: number, job: Job, step?: Step) =>
      `${site}/actions/runs/${run}/job/${job.id}${step ? `#step:${step.number}:1` : ""}`,
    artifact: (run: number, id: number) => `${site}/actions/runs/${run}/artifacts/${id}`,
    blob: (path: string) =>
      `${site}/blob/${head}/${path.split("/").map(encodeURIComponent).join("/")}`,
    comment: (n: number, id: number) => `${site}/pull/${n}#issuecomment-${id}`,
  };
}
type Links = ReturnType<typeof links>;

function ciGate({ run, head }: PrFacts, link: Links): Gate {
  if (!run) return { state: "missing", summary: `CI hasn't run on ${short(head)}`, link: null };
  const result = run.conclusion ?? run.status;
  const summary = `run ${run.id} ${run.status === "completed" ? "concluded" : "is"} ${plain(result, 30)}`;
  const state =
    run.status !== "completed" ? "pending" : result === "success" ? "success" : "failure";
  return { state, summary, link: link.run(run.id) };
}

function guardGate({ statuses, repo, head }: PrFacts, link: Links): Gate {
  const status = statuses.find((one) => one.context === "test-guard");
  if (!status)
    return { state: "missing", summary: `no test-guard status on ${short(head)}`, link: null };
  const summary = plain(status.description ?? "");
  const prefix = `https://github.com/${repo}/actions/runs/`;
  const target = status.target_url ?? "";
  const id = target.startsWith(prefix) ? target.slice(prefix.length) : "";
  const runId = /^[1-9][0-9]*$/.test(id) ? id : undefined;
  const gate = (state: Gate["state"]): Gate => ({
    state,
    summary,
    link: runId ? link.run(Number(runId)) : null,
  });
  if (status.state === "success") return gate("success");
  if (status.state === "pending") return gate("pending");
  return gate(status.state === "failure" && NEEDS_LABEL.test(summary) ? "needs-label" : "failure");
}

function proofComment({ comments, number, head, run }: PrFacts, link: Links) {
  const ours = comments.find((one) => one.user?.login === BOT && one.body?.startsWith(MARKER));
  if (!ours) return { state: "missing" as const, link: null };
  const body = ours.body ?? "";
  const current =
    body.includes(`on \`${short(head)}\``) && (!run || body.includes(`[CI run ${run.id}]`));
  return {
    state: current ? ("current" as const) : ("stale" as const),
    link: link.comment(number, ours.id),
  };
}

/** The step of `job` that runs `command`, as GitHub names unnamed steps ("Run pnpm test"). */
const runs = (step: Step, command: string) =>
  step.name === command ||
  step.name === `Run ${command}` ||
  (command.includes(" ") && step.name.endsWith(` ${command}`));

function findStep(jobs: Job[], command: string) {
  for (const job of jobs) {
    const step = (job.steps ?? []).find((one) => runs(one, command));
    if (step) return { job, step };
  }
  return undefined;
}

const passed = (conclusion: string | null) => conclusion === "success";

function testProof(name: string, facts: PrFacts, link: Links): Proof {
  const files = facts.files ?? [];
  const matches = files.includes(name) ? [name] : files.filter((f) => f.endsWith(`/${name}`));
  const path = matches.length === 1 ? matches[0] : undefined;
  const proof = { kind: "test" as const, name: plain(name), link: path ? link.blob(path) : null };
  if (!path) {
    const why = matches.length > 1 ? "names several files at the head" : "not in the head commit";
    return { ...proof, ok: false, note: why };
  }
  const command = RUNNERS.find((runner) => runner.files.test(path))?.command;
  const found = command ? findStep(facts.jobs, command) : undefined;
  if (!found) return { ...proof, ok: false, note: "at the head, but no CI step runs it" };
  const ok = passed(found.step.conclusion);
  const result = `\`${plain(found.step.name, 80)}\` ${ok ? "passed" : "didn't pass"}`;
  return { ...proof, ok, note: `at the head; ${result} (the step, not this test alone)` };
}

function screenshotProof(name: string, facts: PrFacts, link: Links): Proof {
  const proof = { kind: "screenshot" as const, name: plain(name), link: null };
  const shots = facts.screenshots;
  if (!facts.run || !shots) return { ...proof, ok: false, note: "CI hasn't run on the head" };
  if ("error" in shots) return { ...proof, ok: false, note: plain(shots.error) };
  const base = name.split("/").pop() ?? name;
  const ok = shots.files.some((file) => file === name || file.split("/").pop() === base);
  const where = `CI's e2e-results on run ${facts.run.id}`;
  return {
    ...proof,
    ok,
    note: ok ? `in ${where}` : `not in ${where}`,
    link: link.artifact(facts.run.id, shots.artifactId),
  };
}

/** A code span that names a CI job or step, as proof; null when it names neither. */
function ciProof(span: string, facts: PrFacts, link: Links): Proof | null {
  const run = facts.run;
  if (!run) return null;
  const job = facts.jobs.find((one) => one.name === span);
  const found = job ? { job, step: undefined } : findStep(facts.jobs, span);
  if (!found) return null;
  const conclusion = found.step ? found.step.conclusion : found.job.conclusion;
  const ok = passed(conclusion);
  const what = found.step ? `step \`${plain(found.step.name, 80)}\`` : "job";
  return {
    kind: "ci",
    name: plain(span),
    ok,
    note: `CI ${what} ${ok ? "passed" : "didn't pass"} on run ${run.id}`,
    link: link.step(run.id, found.job, found.step),
  };
}

function proofFor(claim: string, facts: PrFacts, link: Links): Proof[] {
  const refs = proofRefs(claim);
  return [
    ...refs.tests.map((name) => testProof(name, facts, link)),
    ...refs.screenshots.map((name) => screenshotProof(name, facts, link)),
    ...refs.spans.flatMap((span) => ciProof(span, facts, link) ?? []),
  ];
}

/** The status of a criterion with this claim and proof, and why, before the reviewer's word. */
function judged(claim: string | null, proof: Proof[]): Pick<CriterionEvidence, "status" | "why"> {
  if (claim === null) {
    return {
      status: "unproven",
      why: "the PR's Done criteria and proof section has no row for it",
    };
  }
  if (markedInconclusive(claim))
    return { status: "inconclusive", why: "the PR marks it inconclusive" };
  if (proof.length === 0) {
    return { status: "unproven", why: "its row names no test file, CI step or screenshot" };
  }
  const failed = proof.find((one) => !one.ok);
  if (failed) return { status: "unproven", why: `${failed.name}: ${failed.note}` };
  return { status: "proven", why: "every proof its row names checks out" };
}

function criterionEvidence(
  criterion: Criterion,
  claim: string | null,
  facts: PrFacts,
  link: Links,
  verdict: ReviewResult | null,
): CriterionEvidence {
  const proof = claim === null ? [] : proofFor(claim, facts, link);
  const review = verdict?.criteria.find((one) => one.id === criterion.id);
  const reviewLine = review ? plain(`${review.status}: ${review.why}`) : null;
  const status =
    review?.status === "unmet"
      ? { status: "unmet" as const, why: `the reviewer marks it unmet: ${plain(review.why)}` }
      : judged(claim, proof);
  return {
    id: criterion.id,
    text: plain(criterion.text),
    check: criterion.check === null ? null : plain(criterion.check),
    ...status,
    claim: claim === null ? null : plain(claim, BLOCK),
    proof,
    review: reviewLine,
  };
}

/**
 * Why the PR's ticket can't give criteria, or null when it can.
 * TODO(conductor phase 4, PR #39): check the ticket against the one the conductor routed this PR
 * from. Until then the ticket is whichever one the PR body says it closes, so a worker could point
 * its PR at an easier ticket of the same repo; the user sees which ticket it is on the page.
 */
function ticketProblem(facts: PrFacts, criteria: Criterion[]): string | null {
  if (facts.closes.length === 0)
    return "the PR closes no ticket, so it has no done criteria to check";
  if (facts.closes.length > 1) {
    return `the PR closes ${facts.closes.length} tickets (${facts.closes.map((n) => `#${n}`).join(", ")}); the done check reads one`;
  }
  if (criteria.length === 0) return `ticket #${facts.closes[0]} has no done criteria`;
  return null;
}

/** What the verdict says against done, or null when it's `ship` on the head. */
function verdictProblem(verdict: ReviewResult | string, head: string): string | null {
  if (typeof verdict === "string") {
    return `the review verdict doesn't fit the ReviewResult schema (${plain(verdict)}), so it counts as error`;
  }
  if (verdict.reviewedHead !== head) {
    return `the review verdict is stale: it judged ${short(verdict.reviewedHead)}, the head is ${short(head)}`;
  }
  return verdict.verdict === "ship" ? null : `the review verdict is ${verdict.verdict}, not ship`;
}

function gateProblems(ci: Gate, guard: Gate, comment: EvidencePage["proofComment"]): string[] {
  const problems: string[] = [];
  if (ci.state !== "success") problems.push(`CI hasn't passed on the head: ${ci.summary}`);
  if (guard.state !== "success" && guard.state !== "needs-label") {
    problems.push(`test-guard hasn't passed on the head (${guard.state}): ${guard.summary}`);
  }
  if (comment.state === "missing") problems.push("CI's proof comment is missing from the PR");
  if (comment.state === "stale") problems.push("CI's proof comment is for an older commit");
  return problems;
}

/** The done check on these facts, with the review verdict (or why it didn't parse) if there is one. */
export function doneCheck(
  facts: PrFacts,
  verdict: ReviewResult | string | null = null,
): EvidencePage {
  const { repo, head } = facts;
  const link = links(repo, head);
  const criteria = facts.ticket ? parseCriteria(facts.ticket.body) : [];
  const rows = proofRows(facts.body);
  const { byId, claims } = matchRows(criteria, rows);
  const review = typeof verdict === "string" ? null : verdict;
  const evidence = criteria.map((c) =>
    criterionEvidence(c, claims.get(c.id) ?? null, facts, link, review),
  );
  const ci = ciGate(facts, link);
  const guard = guardGate(facts, link);
  const comment = proofComment(facts, link);
  const gateReasons = [
    ...gateProblems(ci, guard, comment),
    ...[ticketProblem(facts, criteria)].filter((one) => one !== null),
    ...evidence.filter((c) => c.status === "unmet").map((c) => `${c.id} is unmet: ${c.why}`),
  ];
  // Plan rule 4: a given verdict must be ship on the head, and with none the PR isn't done.
  const reviewReason = verdict === null ? NO_VERDICT : verdictProblem(verdict, head);
  const reasons = reviewReason === null ? gateReasons : [...gateReasons, reviewReason];
  const flags = [
    ...(guard.state === "needs-label" ? [`needs your test approval: ${guard.summary}`] : []),
    ...evidence
      .filter((c) => c.status === "unproven" || c.status === "inconclusive")
      .map((c) => `${c.id} is ${c.status}: ${c.why}`),
    ...(criteria.length > 0 && rows.length > 0 && !byId
      ? [
          "the PR names no criterion numbers (C1, C2, …), so its rows were matched to criteria by order",
        ]
      : []),
  ];
  return {
    repo,
    pr: { number: facts.number, title: plain(facts.title), head, link: link.pr(facts.number) },
    ticket: facts.ticket && {
      number: facts.ticket.number,
      title: plain(facts.ticket.title),
      goal: plain(parseGoal(facts.ticket.body), BLOCK),
      link: link.issue(facts.ticket.number),
    },
    done: reasons.length === 0,
    gatesPass: gateReasons.length === 0,
    reasons,
    flags,
    ci,
    guard,
    proofComment: comment,
    criteria: evidence,
    testChanges: plain(testChanges(facts.body), BLOCK, true),
    verdict: review && {
      verdict: review.verdict,
      reviewedHead: review.reviewedHead,
      current: review.reviewedHead === head,
      summary: plain(review.summary, BLOCK, true),
      findings: review.findings.length,
      adapter: plain(review.adapter, 60),
    },
  };
}
