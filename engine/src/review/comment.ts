// The review's PR comment (docs/plans/reviewer-v1.md, "The comment"): one comment starting
// REVIEW_MARKER, posted with gh by the engine (never by the reviewer), edited in place on every
// later review, and marked stale when the PR's head moves past the commit it judged. Reviewer text
// is untrusted: it is escaped (no HTML, markdown links, `<!--` or live mentions) and capped, and
// every link is built here from the repo, head and path, never taken from reviewer text.
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { Gh } from "../gh.ts";
import { NamesOther } from "../private-names.ts";
import { changedLines } from "./diff.ts";
import { checkerLine } from "./group.ts";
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
/** The same for one an agent showed by running the change: with its command and what that printed. */
const MAX_SHOWN_BODY = 3000;
/** The most the criteria table may take, so findings keep room under MAX_BODY. */
const MAX_CRITERIA = 25_000;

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

/** A path that stays inside the repo: no empty, `.` or `..` segment, no leading slash. */
export const safePath = (file: string) =>
  file.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");

/** A file's line at the head commit, on GitHub: built from IDs and the path, never from reviewer text. */
export function blobUrl(repo: string, head: string, file: string, line: number | null): string {
  if (!safePath(file)) throw new Error(`not a path in the repo: ${JSON.stringify(file)}`);
  const path = file.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/blob/${head}/${path}${line ? `#L${line}` : ""}`;
}

/**
 * The finding files a comment may link: safe paths that the diff changes or that are files in the
 * PR's copy. Anything else (a path the reviewer made up) is shown, but not linked.
 */
export async function linkablePaths(findings: Finding[], diff: string, clone: string | null) {
  const changed = changedLines(diff);
  const linkable = new Set<string>();
  for (const file of new Set(findings.flatMap((f) => f.file ?? []))) {
    if (!safePath(file)) continue;
    const inClone = clone
      ? await lstat(join(clone, file)).then(
          (s) => s.isFile(),
          () => false,
        )
      : false;
    if (changed.has(file) || inClone) linkable.add(file);
  }
  return linkable;
}

type Place = Pick<Finding, "file" | "line">;

function where({ file, line }: Place, repo: string, head: string, linkable: ReadonlySet<string>) {
  if (!file) return "no file";
  const name = codeSpan(`${file}${line ? `:${line}` : ""}`);
  if (!safePath(file) || !linkable.has(file)) {
    return `${name} (not linked: not in the diff or the PR's files)`;
  }
  return `[${name}](${blobUrl(repo, head, file, line)})`;
}

function findingLine(
  finding: Finding,
  repo: string,
  head: string,
  n: number,
  linkable: ReadonlySet<string>,
  most: number,
): string {
  const place = where(finding, repo, head, linkable);
  const outside = finding.file && finding.inDiff === false ? " (not in the diff)" : "";
  const criterion = finding.criterion ? ` ${codeSpan(finding.criterion)}` : "";
  const head1 = `${n}. **${finding.severity}** ${place}${outside}${criterion} ${codeSpan(finding.category, 40)}: ${escapeText(finding.title, 200)}`;
  return `${head1}<br>${escapeText(finding.body, most)}`;
}

/** Lines while they fit in `budget` characters, then one saying how many more there were. */
function capped(lines: string[], budget: number, what: string): string[] {
  const kept: string[] = [];
  let size = 0;
  for (const [i, line] of lines.entries()) {
    if (size + line.length > budget)
      return [...kept, `${lines.length - i} more ${what} not shown here.`];
    kept.push(line);
    size += line.length + 1;
  }
  return kept;
}

function criteriaTable(result: ReviewResult): string[] {
  if (!result.criteria.length) return ["No done criteria were given to judge."];
  const most = result.ran ? 500 : 300;
  const row = (c: ReviewResult["criteria"][number]) =>
    `| ${codeSpan(c.id)} | ${c.status} | ${escapeText(c.proof, most) || "none"} | ${escapeText(c.why, most)} |`;
  const rows = capped(result.criteria.map(row), MAX_CRITERIA, "criteria");
  return ["| Criterion | Status | Proof | Why |", "|---|---|---|---|", ...rows];
}

/** The verdict of an agent that ran the change, in pstack's words; `block` is no pass. */
function inWords({ verdict, findings, ran }: ReviewResult): string {
  if (!ran) return verdict;
  if (verdict === "ship") return findings.length ? "PASS+NOTES" : "PASS";
  return verdict === "fix" ? "FAIL" : "not a pass: it waits for you";
}

/** What it did to say so, and how much it said without showing it. */
function ranLine({ ran }: ReviewResult): string[] {
  if (!ran) return [];
  const { commands, dropped } = ran;
  return [
    `It ran the version before and the version after: ${commands} command${commands === 1 ? "" : "s"}. Findings dropped for want of a command it ran and what that printed: ${dropped}.`,
  ];
}

/** What each of a group came to. */
const groupLines = ({ group }: ReviewResult): string[] =>
  group ? ["", ...group.checkers.map((one) => `- ${escapeText(checkerLine(one), 400)}`)] : [];

function safetyLine({ safety }: ReviewResult): string[] {
  if (!safety) return [];
  const { status, fact, why } = safety;
  return [`**Safe because** (${status}): ${escapeText(fact, 300)}<br>${escapeText(why, 300)}`, ""];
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

/**
 * The comment for a review of `repo`'s PR, judged at `result.reviewedHead`, linking only the
 * finding files in `linkable` (see linkablePaths). At most MAX_BODY characters plus the ending.
 */
export function renderReview(
  result: ReviewResult,
  repo: string,
  ciRunId: number | null,
  linkable: ReadonlySet<string>,
): string {
  if (!REPO.test(repo)) throw new Error(`not a repo name: ${repo}`);
  if (!SHA.test(result.reviewedHead)) throw new Error(`not a commit: ${result.reviewedHead}`);
  const top = [
    REVIEW_MARKER,
    headMarker(result.reviewedHead),
    `### iStack review: ${inWords(result)}`,
    metaLine(result, repo, ciRunId),
    ...ranLine(result),
    ...groupLines(result),
    "",
    escapeText(result.summary, 600),
    "",
    ...criteriaTable(result),
    "",
    ...safetyLine(result),
    "**Findings**",
    "",
  ].join("\n");
  const end = [
    "",
    "Posted by iStack's engine. The verdict is evidence for you: never a status, check, label or review.",
  ];
  const most = result.ran ? MAX_SHOWN_BODY : MAX_FINDING_BODY;
  const findings = result.findings.length
    ? result.findings.map((f, i) =>
        findingLine(f, repo, result.reviewedHead, i + 1, linkable, most),
      )
    : ["No findings."];
  return [top, ...capped(findings, MAX_BODY - top.length, "finding(s)"), ...end].join("\n");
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
 * iStack's comment on the PR that starts with `marker`, its review if none is named: written by gh's own
 * login (anyone can post a marked comment, and the repo's owner could edit theirs). `gh api` names the
 * repo in its path.
 */
export async function findReviewComment(
  gh: Gh,
  repo: string,
  pr: number,
  marker: string = REVIEW_MARKER,
) {
  const me = (await gh(["api", "user", "--jq", ".login"])).trim();
  const pages = JSON.parse(
    await gh(["api", "--paginate", "--slurp", `repos/${repo}/issues/${pr}/comments`]),
  ) as IssueComment[][];
  return pages.flat().find((c) => c.user?.login === me && c.body?.startsWith(marker));
}

async function addComment(gh: Gh, repo: string, pr: number, body: string): Promise<number> {
  const path = `repos/${repo}/issues/${pr}/comments`;
  const made = JSON.parse(await gh(["api", "--method", "POST", path, "-f", `body=${body}`]));
  return (made as IssueComment).id;
}

/** What stands in a comment for words that can't be posted. A stranger may read it, so it doesn't say why. */
export const LEFT_OUT = "What it says isn't posted here: iStack's window has all of it.";

/** A review's comment with none of the reviewer's words: its markers, which verdict it is, and LEFT_OUT. */
export const wordless = (review: string): string =>
  [...review.split("\n").slice(0, 3), "", LEFT_OUT].join("\n");

/** Sends a comment, or `short` when its words name another of the user's repos: that is refused at every look. */
export async function orShort<T>(
  post: (body: string) => Promise<T>,
  body: string,
  short: string,
): Promise<T> {
  try {
    return await post(body);
  } catch (error) {
    if (!(error instanceof NamesOther)) throw error;
    return post(short);
  }
}

/** Posts a comment that starts with `marker`, unless one is there: GitHub may have taken it, its answer lost. */
export async function postOnce(
  gh: Gh,
  repo: string,
  pr: number,
  { marker, body }: { marker: string; body: string },
): Promise<void> {
  if (!(await findReviewComment(gh, repo, pr, marker))) await addComment(gh, repo, pr, body);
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
  return { id: await addComment(gh, repo, pr, body), action: "created" };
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
