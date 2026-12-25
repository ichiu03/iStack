// What the outside reviewer, a login on GitHub that the user named, says of a PR now. Only GitHub's own
// record counts: its reviews and the comments it left on lines, by that exact login. Its words are data:
// they reach the ticket's agent as a quote, never pass anything, and never land in what iStack posts. See
// docs/architecture.md, "An outside reviewer".
import type { Gh } from "../gh.ts";
import { renderReview } from "./comment.ts";
import { plain } from "./plain.ts";
import {
  FINDING,
  type Finding,
  LIMITS,
  OUTSIDE,
  type ReviewResult,
  schemaErrors,
} from "./result.ts";

interface Author {
  login: string;
  /** `Bot` for an app: GitHub leaves the `[bot]` out of its login here, and a user may have the rest of it. */
  __typename: string;
}

/** One of a PR's reviews, whoever wrote it. */
export interface GivenReview {
  id: string;
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED or PENDING. */
  state: string;
  body: string;
  submittedAt: string | null;
  author: Author | null;
  /** The commit it is of; null once GitHub has lost that. */
  commit: { oid: string } | null;
}

/** A conversation on a line of the PR, by what began it. */
export interface Thread {
  isResolved: boolean;
  /** The line has changed since. */
  isOutdated: boolean;
  path: string;
  line: number | null;
  comments: {
    nodes: { author: Author | null; body: string; pullRequestReview: { id: string } | null }[];
  };
}

/** What GitHub shows of a PR's reviews now. */
export interface GivenReviews {
  head: string;
  /** It goes into the repo's default branch. A smaller one, into a ticket's own, never waits for the seat. */
  big: boolean;
  reviews: GivenReview[];
  threads: Thread[];
}

/** What the outside reviewer says of the PR's newest commit. */
export type Word =
  /** Nothing to change; `note` is what it wrote with a review that neither approves nor asks for changes. */
  | { says: "passes"; note: string | null }
  | { says: "changes"; findings: Finding[] }
  /** Nothing yet; `stands` when it asked for changes on an older commit and hasn't taken that back. */
  | { says: "waits"; stands: boolean };

const QUERY = `query($owner: String!, $name: String!, $pr: Int!, $reviews: String, $threads: String) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    pullRequest(number: $pr) {
      headRefOid
      baseRefName
      reviews(first: 100, after: $reviews) {
        pageInfo { hasNextPage endCursor }
        nodes { id state body submittedAt author { login __typename } commit { oid } }
      }
      reviewThreads(first: 100, after: $threads) {
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved isOutdated path line
          comments(first: 1) {
            nodes { author { login __typename } body pullRequestReview { id } }
          }
        }
      }
    }
  }
}`;

interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
}

interface Answer {
  data: {
    repository: {
      defaultBranchRef: { name: string } | null;
      pullRequest: {
        headRefOid: string;
        baseRefName: string;
        reviews: Page<GivenReview>;
        reviewThreads: Page<Thread>;
      };
    };
  };
}

/** Every review and conversation of a PR, as GitHub has them now. */
export async function givenReviews(gh: Gh, repo: string, pr: number): Promise<GivenReviews> {
  const [owner, name] = repo.split("/");
  const fixed = ["-f", `query=${QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`];
  const read: Pick<GivenReviews, "reviews" | "threads"> = { reviews: [], threads: [] };
  // Where each list goes on. One that has ended gives nothing more after its last.
  const after = new Map<string, string>();
  for (;;) {
    const from = [...after].flatMap(([list, cursor]) => ["-f", `${list}=${cursor}`]);
    const said = await gh(["api", "graphql", ...fixed, "-F", `pr=${pr}`, ...from]);
    const { defaultBranchRef, pullRequest } = (JSON.parse(said) as Answer).data.repository;
    const { headRefOid, baseRefName, reviews, reviewThreads } = pullRequest;
    read.reviews.push(...reviews.nodes);
    read.threads.push(...reviewThreads.nodes);
    const pages = { reviews: reviews.pageInfo, threads: reviewThreads.pageInfo };
    if (!Object.values(pages).some(({ hasNextPage }) => hasNextPage))
      return { ...read, head: headRefOid, big: baseRefName === defaultBranchRef?.name };
    for (const [list, { endCursor }] of Object.entries(pages))
      if (endCursor) after.set(list, endCursor);
  }
}

/** Whether that is who the user named, to the letter but for its case, which GitHub's logins don't have. */
const isBy = (author: Author | null, login: string) => {
  const name = author?.__typename === "Bot" ? `${author.login}[bot]` : author?.login;
  return name?.toLowerCase() === login.toLowerCase();
};

const DECIDES = ["APPROVED", "CHANGES_REQUESTED"];
/** What CodeRabbit writes in a review for what it couldn't put on a line. */
const OFF_LINE = /outside (?:the |of the )?diff range/i;

const isBlank = (text: string) => !/[^\s\p{C}]/u.test(text);

/** The first line of its words, for a list. */
const titled = (body: string) =>
  plain(body.split(/\r?\n/).find((line) => !isBlank(line)) ?? "It gave no words", LIMITS.title);

const found = (body: string, at: Partial<Pick<Thread, "path" | "line">> = {}): Finding => {
  const { path = "", line = null } = at;
  const odd = schemaErrors(FINDING.properties?.file ?? {}, path).length > 0;
  return {
    ...{ file: odd ? null : path, line: odd ? null : line, severity: "major" },
    ...{ title: titled(body), body: plain(body, LIMITS.body, true), category: "outside-review" },
  };
};

/**
 * What `login` says of the PR's newest commit, by what stands on GitHub now. A review it dismissed, or that
 * was dismissed, says nothing. It has spoken once it has reviewed that very commit: with a state that
 * decides, words, or a comment on a line; a mere answer in a conversation is no review. Then it asks for
 * changes while its last deciding review does and is of that commit, or while a comment it left on a line
 * is neither settled nor out of date, unless it approved after that.
 */
export function wordOf({ head, big, reviews, threads }: GivenReviews, login: string): Word {
  if (!big) return { says: "passes", note: null };
  const own = reviews
    .filter(({ author, state }) => isBy(author, login) && !["DISMISSED", "PENDING"].includes(state))
    .sort((a, b) => (a.submittedAt ?? "").localeCompare(b.submittedAt ?? ""));
  const last = own.findLast(({ state }) => DECIDES.includes(state));
  const since = last?.state === "APPROVED" ? own.indexOf(last) : 0;
  const left = new Set(own.slice(since).map(({ id }) => id));
  const began = (thread: Thread, from: Set<string>) => {
    const [one] = thread.comments.nodes;
    return isBy(one?.author ?? null, login) && from.has(one?.pullRequestReview?.id ?? "");
  };
  const here = own.filter(({ commit }) => commit?.oid === head);
  const says = here.filter(
    ({ id, state, body }) =>
      DECIDES.includes(state) || !isBlank(body) || threads.some((one) => began(one, new Set([id]))),
  );
  const refuses = last?.state === "CHANGES_REQUESTED";
  if (!says.length) return { says: "waits", stands: refuses };
  const open = threads.filter((one) => !one.isResolved && !one.isOutdated && began(one, left));
  const words = says.filter((one) => one === last && refuses);
  const offLine = says.filter(
    (one) => left.has(one.id) && !words.includes(one) && OFF_LINE.test(one.body),
  );
  const findings = [
    ...open.map((one) => found(one.comments.nodes[0]?.body ?? "", one)),
    ...[...words, ...offLine].map(({ body }) => found(body)),
  ];
  if (findings.length) return { says: "changes", findings: findings.slice(0, LIMITS.findings) };
  if (refuses) return { says: "waits", stands: true };
  const note = says.findLast(({ state, body }) => state === "COMMENTED" && !isBlank(body));
  return { says: "passes", note: note?.body ?? null };
}

/** What it asks to change as a `fix`, which no agent of iStack's reviewed for. */
export function outsideResult(login: string, head: string, findings: Finding[]): ReviewResult {
  const many = findings.length === 1 ? "1 comment" : `${findings.length} comments`;
  return {
    ...{ verdict: "fix", findings, criteria: [], reviewedHead: head, adapter: OUTSIDE },
    summary: `The outside reviewer, ${plain(login, 100)}, asked for changes: ${many}. iStack's own check had passed this commit.`,
    ...{ model: null, costUsd: 0, minutes: 0 },
  };
}

/** What iStack's comment on the PR says of that: where, and not a word of the reviewer's own. */
export function outsideComment(result: ReviewResult, repo: string): string {
  const findings = result.findings.map((one) => ({
    ...one,
    title: "a comment of the outside reviewer's",
    body: "Its own words are on this pull request.",
  }));
  return renderReview({ ...result, findings }, repo, null, new Set());
}
