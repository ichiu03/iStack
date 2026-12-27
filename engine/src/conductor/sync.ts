// Sync: pull open `status:triage` issues from GitHub into the ticket store. Idempotent, and it
// never deletes: an issue that closed or lost the label is marked so.
import type { GithubStatus, SyncResult, Ticket, TicketKey } from "../api.ts";
import { forRepo, type Gh, labelValue, ticketLabels } from "../gh.ts";
import type { TicketFacts, TicketStore } from "./store.ts";
import type { AwaitedStatus } from "./wait-rows.ts";

export const TRIAGE_LABEL = "status:triage";
/** gh lists 30 issues unless told otherwise; a list this long may be cut short, so sync refuses it. */
const LIMIT = 1000;
const FIELDS = "number,title,labels,state,createdAt";
/** The list asks for bodies too: the approval view shows their start, and runs check them. */
const LIST_FIELDS = `${FIELDS},body`;
/** What gh says about an issue that was deleted (or that it otherwise can't find). */
export const UNRESOLVABLE = /Could not resolve to an issue/i;

interface Issue {
  number: number;
  title: string;
  labels: { name: string }[];
  state: "OPEN" | "CLOSED";
  createdAt: string;
  body?: string;
  author?: { login: string };
}

function githubStatus(issue: Issue): GithubStatus {
  if (issue.state === "CLOSED") return "closed";
  return issue.labels.some((label) => label.name === TRIAGE_LABEL) ? "open" : "unlabelled";
}

function facts(repo: string, issue: Issue): TicketFacts {
  return {
    repo,
    number: issue.number,
    title: issue.title,
    ...ticketLabels(issue.labels),
    complexity: labelValue(issue.labels, "complexity"),
    github: githubStatus(issue),
    filed_at: issue.createdAt,
  };
}

async function openTriageIssues(gh: Gh): Promise<Issue[]> {
  const args = ["issue", "list", "--label", TRIAGE_LABEL, "--state", "open"];
  const issues = JSON.parse(
    await gh([...args, "--limit", String(LIMIT), "--json", LIST_FIELDS]),
  ) as Issue[];
  if (issues.length >= LIMIT) {
    throw new Error(`gh listed ${issues.length} triage issues, its limit; sync can't see them all`);
  }
  return issues;
}

/**
 * One issue's facts as GitHub shows them now, its body (for a worker's brief) and who filed it.
 * `gh` names the repo with `-R` (see forRepo).
 */
export async function fetchIssue(gh: Gh, repo: string, number: number) {
  const issue = JSON.parse(
    await gh(["issue", "view", String(number), "--json", `${LIST_FIELDS},author`]),
  ) as Issue;
  return { facts: facts(repo, issue), body: issue.body ?? "", author: issue.author?.login ?? "" };
}

/** Keeps what GitHub says now of one ticket, and answers it. */
export async function syncTicket(
  store: TicketStore,
  anyRepoGh: Gh,
  { repo, number }: TicketKey,
  now: () => Date,
) {
  const issue = await fetchIssue(forRepo(anyRepoGh, repo), repo, number);
  store.upsert(issue.facts, now());
  store.setBody(repo, number, issue.body);
  return issue;
}

/**
 * What GitHub says now of an issue a ticket waits for. One closed is merged only if a merged PR of
 * this repo closed it; a PR's own number is answered the same way.
 */
export async function fetchAwaited(
  anyRepoGh: Gh,
  repo: string,
  number: number,
): Promise<AwaitedStatus> {
  const gh = forRepo(anyRepoGh, repo);
  const view = async (what: "issue" | "pr", id: number, fields: string) =>
    JSON.parse(await gh([what, "view", String(id), "--json", fields])) as {
      state: "OPEN" | "CLOSED" | "MERGED";
      closedByPullRequestsReferences?: { number: number; url: string }[];
    };
  const issue = await view("issue", number, "state,closedByPullRequestsReferences").catch(
    (error: Error) => {
      if (UNRESOLVABLE.test(error.message)) return null;
      throw error;
    },
  );
  if (!issue) return "gone";
  if (issue.state !== "CLOSED") return issue.state === "MERGED" ? "merged" : "open";
  const ours = `/${repo}/pull/`.toLowerCase();
  for (const pr of issue.closedByPullRequestsReferences ?? []) {
    if (!pr.url.toLowerCase().includes(ours)) continue;
    if ((await view("pr", pr.number, "state")).state === "MERGED") return "merged";
  }
  return "closed";
}

/** How many missing tickets GitHub is asked about at a time: a new one shows only once all are answered. */
const MOST_AT_ONCE = 6;

/** A missing ticket's facts as GitHub now shows them, or as they were, marked gone. */
async function recheck(gh: Gh, repo: string, ticket: Ticket): Promise<TicketFacts> {
  try {
    return facts(
      repo,
      JSON.parse(await gh(["issue", "view", String(ticket.number), "--json", FIELDS])),
    );
  } catch (error) {
    if (!UNRESOLVABLE.test((error as Error).message)) throw error;
    const { state, created_at, updated_at, ...kept } = ticket;
    return { ...kept, github: "gone" };
  }
}

/**
 * Asks GitHub for every open triage issue of `repo` (`owner/name`), then about each of its tickets
 * the store still has as open that the list left out (closed, label removed, or deleted). Every gh
 * call names the repo with `-R`, so the folder gh runs in never matters. Writes everything in one
 * transaction, after every gh call has succeeded, so a failing gh leaves the store as it was.
 */
export async function syncTickets(
  store: TicketStore,
  anyRepoGh: Gh,
  repo: string,
  now: Date,
): Promise<SyncResult> {
  const gh = forRepo(anyRepoGh, repo);
  const issues = await openTriageIssues(gh);
  const listed = issues.map((issue) => facts(repo, issue));
  const seen = new Set(listed.map((issue) => issue.number));
  const missing = store
    .tickets()
    .filter((t) => t.repo === repo && t.github === "open" && !seen.has(t.number));
  const rechecked: TicketFacts[] = [];
  for (let at = 0; at < missing.length; at += MOST_AT_ONCE) {
    const some = missing.slice(at, at + MOST_AT_ONCE);
    rechecked.push(...(await Promise.all(some.map((ticket) => recheck(gh, repo, ticket)))));
  }
  const result: SyncResult = { repo, added: [], updated: [], tickets: [] };
  store.transaction(() => {
    for (const one of [...listed, ...rechecked].sort((a, b) => a.number - b.number)) {
      const change = store.upsert(one, now);
      if (change !== "unchanged") result[change].push(one.number);
    }
    for (const issue of issues) store.setBody(repo, issue.number, issue.body ?? "");
  });
  result.tickets = store.tickets();
  return result;
}
