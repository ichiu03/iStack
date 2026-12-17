// The review's PR comment (docs/plans/reviewer-v1.md, "The comment"): one comment starting
// REVIEW_MARKER, posted with gh by the engine (never by the reviewer), edited in place on every
// later review, and marked stale when the PR's head moves past the commit it judged. Reviewer text
// is untrusted: it is escaped (no HTML, markdown links, `<!--` or live mentions) and capped, and
// every link is built here from the repo, head and path, never taken from reviewer text.
import type { Gh } from "../gh.ts";
import type { Finding, ReviewResult } from "./result.ts";

/** Starts the comment, so the next review finds and edits it instead of adding another. */
export const REVIEW_MARKER = "<!-- istack:review -->";
/** The second line: the commit the comment judged, for marking it stale. */
const headMarker = (sha: string) => `<!-- istack:review-head ${sha} -->`;
const HEAD_LINE = /^<!-- istack:review-head ([0-9a-f]{40}) -->$/m;
const STALE_LINE = /^> \*\*Stale:\*\*.*$\n?/m;

/** GitHub's limit on a comment is 65536 characters; the findings stop well before it. */
const MAX_BODY = 60_000;
/** How much of a finding's body the comment shows. */
const MAX_FINDING_BODY = 800;

const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA = /^[0-9a-f]{40}$/;

/** A control or line-separator character as a space; anything else as it is. */
function inert(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  const control = (code < 0x20 && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
  return control || code === 0x2028 || code === 0x2029 ? " " : char;
}

/**
 * Untrusted text as inert markdown: control characters gone, HTML and markdown punctuation
 * escaped, mentions (`@`), issue references (`#1`), `://` and `www.` broken with a zero-width
 * space so nothing links or notifies, line breaks as `<br>`, and at most `max` characters of it.
 */
export function escapeText(text: string, max: number): string {
  const cut = text.length > max ? `${text.slice(0, max)}…` : text;
  return [...cut.replace(/\r\n?/g, "\n")]
    .map(inert)
    .join("")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\\`*_{}[\]()#+\-.!|~:]/g, "\\$&")
    .replace(/@/g, "@&#8203;")
    .replace(/\\#(?=\d)/g, "\\#&#8203;")
    .replace(/\\:\/\//g, "\\:&#8203;//")
    .replace(/www\\\./gi, (www) => `${www.slice(0, 3)}&#8203;\\.`)
    .replace(/\n/g, "<br>");
}

/**
 * Text as a code span: letters, digits and a few path characters only, so nothing in it could end
 * the span or a table cell, or look like markup or a link to a reader.
 */
export const codeSpan = (text: string, max = 120) =>
  `\`${text.slice(0, max).replace(/[^A-Za-z0-9 ._/:+=,~-]/g, "_") || "_"}\``;

const short = (sha: string) => sha.slice(0, 7);

/** A file's line at the head commit, on GitHub: built from IDs and the path, never from reviewer text. */
export function blobUrl(repo: string, head: string, file: string, line: number | null): string {
  const path = file.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/blob/${head}/${path}${line ? `#L${line}` : ""}`;
}

function findingLine(finding: Finding, repo: string, head: string, n: number): string {
  const where = finding.file
    ? `[${codeSpan(`${finding.file}${finding.line ? `:${finding.line}` : ""}`)}](${blobUrl(repo, head, finding.file, finding.line)})`
    : "no file";
  const outside = finding.file && finding.inDiff === false ? " (not in the diff)" : "";
  const criterion = finding.criterion ? ` ${codeSpan(finding.criterion)}` : "";
  const head1 = `${n}. **${finding.severity}** ${where}${outside}${criterion} ${codeSpan(finding.category, 40)}: ${escapeText(finding.title, 200)}`;
  return `${head1}<br>${escapeText(finding.body, MAX_FINDING_BODY)}`;
}

function criteriaTable(result: ReviewResult): string[] {
  if (!result.criteria.length) return ["No done criteria were given to judge."];
  const row = (c: ReviewResult["criteria"][number]) =>
    `| ${codeSpan(c.id)} | ${c.status} | ${escapeText(c.proof, 300) || "none"} | ${escapeText(c.why, 300)} |`;
  return ["| Criterion | Status | Proof | Why |", "|---|---|---|---|", ...result.criteria.map(row)];
}

function findingLines(result: ReviewResult, repo: string, size: number): string[] {
  if (!result.findings.length) return ["No findings."];
  const lines: string[] = [];
  for (const [i, finding] of result.findings.entries()) {
    const line = findingLine(finding, repo, result.reviewedHead, i + 1);
    if (size + line.length > MAX_BODY) {
      lines.push(`${result.findings.length - i} more finding(s) not shown here.`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return lines;
}

function metaLine(result: ReviewResult, repo: string, ciRunId: number | null): string {
  const model = result.model ? ` (${codeSpan(result.model, 100)})` : "";
  const cost = result.costUsd === null ? "" : `, $${result.costUsd.toFixed(2)}`;
  const minutes = result.minutes === null ? "" : `, ${result.minutes.toFixed(1)} min`;
  const run = Number.isSafeInteger(ciRunId) && (ciRunId as number) > 0;
  const ci = run
    ? ` CI: [run ${ciRunId}](https://github.com/${repo}/actions/runs/${ciRunId}).`
    : "";
  return `Judged ${codeSpan(short(result.reviewedHead))} by ${codeSpan(result.adapter, 40)}${model}${cost}${minutes}.${ci}`;
}

/** The comment for a review of `repo`'s PR, judged at `result.reviewedHead`. */
export function renderReview(result: ReviewResult, repo: string, ciRunId: number | null): string {
  if (!REPO.test(repo)) throw new Error(`not a repo name: ${repo}`);
  if (!SHA.test(result.reviewedHead)) throw new Error(`not a commit: ${result.reviewedHead}`);
  const top = [
    REVIEW_MARKER,
    headMarker(result.reviewedHead),
    `### iStack review: ${result.verdict}`,
    metaLine(result, repo, ciRunId),
    "",
    escapeText(result.summary, 600),
    "",
    ...criteriaTable(result),
    "",
    "**Findings**",
    "",
  ].join("\n");
  const end = [
    "",
    "Posted by iStack's engine. The verdict is evidence for you: never a status, check, label or review.",
  ];
  return [top, ...findingLines(result, repo, top.length), ...end].join("\n");
}

/** The commit a review comment judged, or null when it names none. */
export const judgedHead = (body: string) => HEAD_LINE.exec(body)?.[1] ?? null;

/**
 * The comment marked stale for a PR whose head is now `head`: one line under the markers saying
 * which commit it judged (an older stale line is replaced). Unchanged when it judged `head`.
 */
export function staleBody(body: string, head: string): string {
  const judged = judgedHead(body);
  if (!judged || judged === head || !SHA.test(head)) return body;
  const line = `> **Stale:** judged ${codeSpan(short(judged))}; the PR's head is now ${codeSpan(short(head))}.\n`;
  const lines = body.replace(STALE_LINE, "").split("\n");
  return [...lines.slice(0, 2), line.trimEnd(), ...lines.slice(2)].join("\n");
}

interface IssueComment {
  id: number;
  body?: string;
  user: { login: string } | null;
}

/**
 * The PR's review comment: marked, and written by gh's own login (anyone can post a marked
 * comment, and the repo's owner could edit theirs). `gh api` names the repo in its path.
 */
export async function findReviewComment(gh: Gh, repo: string, pr: number) {
  const me = (await gh(["api", "user", "--jq", ".login"])).trim();
  const pages = JSON.parse(
    await gh(["api", "--paginate", "--slurp", `repos/${repo}/issues/${pr}/comments`]),
  ) as IssueComment[][];
  return pages.flat().find((c) => c.user?.login === me && c.body?.startsWith(REVIEW_MARKER));
}

const editComment = (gh: Gh, repo: string, id: number, body: string) =>
  gh(["api", "--method", "PATCH", `repos/${repo}/issues/comments/${id}`, "-f", `body=${body}`]);

/** Posts the review on the PR, or edits the review comment already there. */
export async function postReview(
  gh: Gh,
  repo: string,
  pr: number,
  body: string,
): Promise<{ id: number; action: "created" | "edited" }> {
  const existing = await findReviewComment(gh, repo, pr);
  if (existing) {
    await editComment(gh, repo, existing.id, body);
    return { id: existing.id, action: "edited" };
  }
  const path = `repos/${repo}/issues/${pr}/comments`;
  const made = JSON.parse(await gh(["api", "--method", "POST", path, "-f", `body=${body}`]));
  return { id: (made as IssueComment).id, action: "created" };
}

/** Marks the PR's review comment stale if it judged a commit other than `head`. */
export async function markStale(gh: Gh, repo: string, pr: number, head: string) {
  const existing = await findReviewComment(gh, repo, pr);
  if (!existing?.body) return "none";
  const body = staleBody(existing.body, head);
  if (body === existing.body) return "current";
  await editComment(gh, repo, existing.id, body);
  return "marked";
}
