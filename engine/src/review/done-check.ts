// Layer 6's done check (docs/plans/reviewer-v1.md, section 4): plain code, no model. A PR is done,
// ready for the user, only when on its head commit CI and `test-guard` pass, every done criterion
// is proven (unproven, inconclusive and unmet all stop it), the review verdict is `ship` with nothing
// it couldn't prove, and CI's proof comment is for that commit. A guard failing only for want of the
// user's `tests-approved` label still reaches the user, flagged. The verdict is read, never trusted
// for CI, the guard or the proof: those come from GitHub's own records.

import { isCollected } from "../../../ci/check-files.ts";
import { BOT, type Job, MARKER, type Step } from "../../../ci/proof-comment.ts";
import type { CriterionEvidence, EvidencePage, Gate, Proof } from "../api.ts";
import { NOT_STARTED, neverStarted } from "./ci-end.ts";
import type { PrFacts } from "./facts.ts";
import {
  type Criterion,
  doubt,
  parseCriteria,
  parseGoal,
  plainCriterion,
  proofRefs,
  readProof,
  saidUnder,
  testChanges,
} from "./markdown.ts";
import { BLOCK, plain } from "./plain.ts";
import { changedWords } from "./prose.ts";
import { isKept, shownNames } from "./shown-files.ts";
import type { ReviewResult } from "./verdict.ts";

export { plain } from "./plain.ts";

/** The reason a PR given no review verdict isn't done. */
export const NO_VERDICT = "no review verdict yet";

/**
 * The endings of `ci/test-guard.ts`'s two failures that only the user's label can clear: never
 * labelled, and labelled at a commit protected changes have since moved past. engine/test keeps
 * them in step with the guard's own messages.
 */
export const NEEDS_LABEL = /(?:add the tests-approved label|add it again) to pass this check\.$/;

/** The commands CI runs each kind of test file with; a test counts when that step passed. A `.spec` file outside
 * `e2e/` may be anyone's, so none is known to run it. */
const RUNNERS = [
  { files: /\.test\.tsx?$|(?:^|\/)test-[\w-]+\.sh$/, command: "pnpm test" },
  { files: /(?:^|\/)e2e\/.*\.spec\.tsx?$/, command: "pnpm e2e" },
];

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

/** CI's one job that needs all the others, which GitHub takes for passed also when it was skipped. */
const REQUIRED_JOB = "check";

/** Why a run that concluded success doesn't show that every check passed, or null. */
function emptyPass({ jobs, more_jobs }: PrFacts): string | null {
  if (more_jobs) return "it has more jobs than iStack reads";
  const required = jobs.filter((job) => job.name === REQUIRED_JOB);
  const job = `job \`${REQUIRED_JOB}\``;
  if (!required.length) return `it has no ${job}, so nothing says what it checked`;
  const other = required.find((one) => one.conclusion !== "success");
  if (!other) return null;
  if (other.conclusion === "skipped") return `its ${job} was skipped, so it checked nothing`;
  return `its ${job} ended as ${plain(other.conclusion ?? "unfinished", 30)}`;
}

/** What to call a CI that didn't pass: that it failed, or what is missing from a run that succeeded. */
export const ciFailed = ({ summary }: Gate): string =>
  summary?.endsWith(NOT_STARTED)
    ? NOT_STARTED
    : summary?.includes(" concluded success, but ")
      ? `CI ${summary}`
      : "CI failed";

function ciGate(facts: PrFacts, link: Links): Gate {
  const { run, head } = facts;
  if (!run) return { state: "missing", summary: `CI hasn't run on ${short(head)}`, link: null };
  const result = run.conclusion ?? run.status;
  const summary = `run ${run.id} ${run.status === "completed" ? "concluded" : "is"} ${plain(result, 30)}`;
  const unrun = result === "failure" && neverStarted(facts.jobs) && NOT_STARTED;
  const but = result === "success" ? emptyPass(facts) : unrun;
  if (but) return { state: "failure", summary: `${summary}, but ${but}`, link: link.run(run.id) };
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
export const runs = (step: Pick<Step, "name">, command: string) =>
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

/** The command that runs a test file; in iStack itself, only one of those its commands look for. */
function runnerOf(path: string, { is_own }: PrFacts): string | undefined {
  if (is_own && !isCollected(path)) return undefined;
  return RUNNERS.find((runner) => runner.files.test(path))?.command;
}

function testProof(name: string, facts: PrFacts, link: Links): Proof {
  const files = facts.files ?? [];
  const matches = files.includes(name) ? [name] : files.filter((f) => f.endsWith(`/${name}`));
  const path = matches.length === 1 ? matches[0] : undefined;
  const proof = { kind: "test" as const, name: plain(name), link: path ? link.blob(path) : null };
  if (!path) {
    const why = matches.length > 1 ? "names several files at the head" : "not in the head commit";
    return { ...proof, ok: false, note: why };
  }
  const command = runnerOf(path, facts);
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

/** The kept files a row names, in a ticket that says what proof the user wants: whether they show it is the review's. */
function shownProof(claim: string, { ticket, kept = [] }: PrFacts): Proof[] {
  if (!ticket || saidUnder(ticket.body, "Proof wanted") === null) return [];
  const names = shownNames(claim).filter((name) => isKept(name, kept));
  const said = { ok: true, note: "kept on your Mac, from a run of this ticket", link: null };
  return names.map((name) => ({ kind: "shown", name, ...said }));
}

function proofFor(claim: string, facts: PrFacts, link: Links): Proof[] {
  const refs = proofRefs(claim);
  const shown = shownProof(claim, facts);
  const fromCi = refs.screenshots.filter(
    (path) => !shownNames(path).some((name) => shown.some((one) => one.name === name)),
  );
  return [
    ...refs.tests.map((name) => testProof(name, facts, link)),
    ...fromCi.map((name) => screenshotProof(name, facts, link)),
    ...shown,
    ...refs.spans.flatMap((span) => ciProof(span, facts, link) ?? []),
  ];
}

type Judged = Pick<CriterionEvidence, "status" | "why">;

/**
 * Why a criterion's row can't prove it, whatever else holds, or `section`, what is wrong with the
 * PR's whole proof section; null when the row names proof to look at.
 */
export function rowProblem(
  claim: string | null,
  namesProof: boolean,
  section: string | null,
): Judged | null {
  if (claim === null) {
    return {
      status: "unproven",
      why: "the PR's Done criteria and proof section has no row for it",
    };
  }
  const said = doubt(claim);
  if (said && /inconclusive/i.test(claim))
    return { status: "inconclusive", why: "the PR marks it inconclusive" };
  if (said) return { status: "unproven", why: `its row in the PR says "${plain(said, 60)}"` };
  if (!namesProof)
    return { status: "unproven", why: "its row names no test file, CI step or screenshot" };
  return section === null ? null : { status: "unproven", why: section };
}

/** The status of a criterion with this claim and proof, and why, before the reviewer's word. */
function judged(claim: string | null, proof: Proof[], section: string | null): Judged {
  const problem = rowProblem(claim, proof.length > 0, section);
  if (problem) return problem;
  const failed = proof.find((one) => !one.ok);
  if (failed) return { status: "unproven", why: `${failed.name}: ${failed.note}` };
  return { status: "proven", why: "every proof its row names checks out" };
}

/** That status with the reviewer's word on it, which can only take proof away. */
function withReview(own: Judged, review: ReviewResult["criteria"][number] | undefined): Judged {
  const status = review?.status;
  const takes = status === "unmet" || (status === "unproven" && own.status === "proven");
  return takes
    ? { status, why: `the reviewer marks it ${status}: ${plain(review?.why ?? "")}` }
    : own;
}

function criterionEvidence(
  criterion: Criterion,
  { claims, problem }: ReturnType<typeof readProof>,
  facts: PrFacts,
  link: Links,
  verdict: ReviewResult | null,
): CriterionEvidence {
  const claim = claims.get(criterion.id) ?? null;
  const proof = claim === null ? [] : proofFor(claim, facts, link);
  const review = verdict?.criteria.find((one) => one.id === criterion.id);
  // By running it, and this very commit: what a reader rests a line on is no check of its own.
  const ran = verdict?.ran && verdict.reviewedHead === facts.head;
  const reviewLine = review ? plain(`${review.status}: ${review.why}`) : null;
  const status = withReview(judged(claim, proof, problem), review);
  return {
    ...plainCriterion(criterion),
    ...status,
    claim: claim === null ? null : plain(claim, BLOCK),
    proof,
    review: reviewLine,
    ...(review?.status === "met" && ran && { checked: plain(review.proof, BLOCK) }),
  };
}

/**
 * Why the PR's ticket can't give criteria, or null when it can. A PR the conductor opened must
 * close the ticket it was run for and no other; any other PR's ticket is the one its body closes,
 * which the user sees on the page.
 */
function ticketProblem(facts: PrFacts, criteria: Criterion[]): string | null {
  if (facts.closes.length === 0)
    return "the PR closes no ticket, so it has no done criteria to check";
  if (facts.closes.length > 1) {
    return `the PR closes ${facts.closes.length} tickets (${facts.closes.map((n) => `#${n}`).join(", ")}); the done check reads one`;
  }
  if (facts.routed !== undefined && facts.closes[0] !== facts.routed) {
    return `the PR closes ticket #${facts.closes[0]}, not #${facts.routed}, the one it was run for`;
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
  if (verdict.verdict !== "ship") return `the review verdict is ${verdict.verdict}, not ship`;
  const { safety } = verdict;
  return safety?.status === "unproven"
    ? `what makes it safe is unproven: ${plain(safety.why)}`
    : null;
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

/** The reasons that nothing will change by itself, once CI has finished. */
const STAYS =
  /^(?:C\d+ is \w+: |CI hasn't passed on the head: run \d+ concluded |test-guard hasn't passed on the head \(failure\)|the PR closes |ticket #\d+ has no done criteria|what makes it safe is unproven: |the review verdict doesn't fit )/;
/** CI may still make any of it pass. */
const CI_GOES_ON = /^CI hasn't passed on the head: (?:CI hasn't run on |run \d+ is )/;

/**
 * Of the reasons `doneCheck` gives, those that keep a PR from being done until someone acts on it. While a
 * check on GitHub is among them its ticket stays in review, as running it again may settle it; the rest is
 * `leftToUser`'s.
 */
export const staysUndone = (reasons: string[]): string[] =>
  reasons.some((one) => CI_GOES_ON.test(one)) ? [] : reasons.filter((one) => STAYS.test(one));

/** Ends why a PR is the user's for what CI never brought. */
const LATE = ", an hour after its CI ended";

/**
 * Why a PR the done check doesn't call done is the user's, or null when that may still pass by itself:
 * CI, `test-guard` and CI's proof comment are all in for the head, so what is left against it is
 * something nobody proved, and only a person can settle that. So it is for what isn't in once CI brings
 * nothing more (`ended`), but not for a check that failed: that may be run again.
 */
export function leftToUser(page: EvidencePage): string | null {
  const { done, reasons, ci, guard, proofComment: comment, ended } = page;
  if (done) return null;
  const all = reasons.join("; ");
  if (!gateProblems(ci, guard, comment).length) return all;
  if (!ended) return null;
  if (ended.why) return ended.why;
  return ci.state !== "success" || guard.state === "failure" ? null : `${all}${LATE}`;
}

/** The done check on these facts, with the review verdict (or why it didn't parse) if there is one. */
export function doneCheck(
  facts: PrFacts,
  verdict: ReviewResult | string | null = null,
): EvidencePage {
  const { repo, head } = facts;
  const link = links(repo, head);
  const criteria = facts.ticket ? parseCriteria(facts.ticket.body) : [];
  const claimed = readProof(criteria, facts.body);
  const review = typeof verdict === "string" ? null : verdict;
  const evidence = criteria.map((c) => criterionEvidence(c, claimed, facts, link, review));
  const ci = ciGate(facts, link);
  const guard = guardGate(facts, link);
  const comment = proofComment(facts, link);
  const gateReasons = [
    ...gateProblems(ci, guard, comment),
    ...[ticketProblem(facts, criteria)].filter((one) => one !== null),
    ...evidence.filter((c) => c.status !== "proven").map((c) => `${c.id} is ${c.status}: ${c.why}`),
  ];
  // Plan rule 4: a given verdict must be ship on the head, and with none the PR isn't done.
  const reviewReason = verdict === null ? NO_VERDICT : verdictProblem(verdict, head);
  const reasons = reviewReason === null ? gateReasons : [...gateReasons, reviewReason];
  const flags = [
    ...(guard.state === "needs-label" ? [`needs your test approval: ${guard.summary}`] : []),
    ...(criteria.length > 0 && claimed.rows.length > 0 && !claimed.byId
      ? [
          "the PR names no criterion numbers (C1, C2, …), so its rows were matched to criteria by order",
        ]
      : []),
  ];
  return {
    repo,
    pr: {
      ...{ number: facts.number, title: plain(facts.title), head, link: link.pr(facts.number) },
      changed: changedWords(facts.body),
    },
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
    ...(facts.ended && { ended: facts.ended }),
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
