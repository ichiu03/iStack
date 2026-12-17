// Sync: pull open `status:triage` issues from GitHub into the ticket store. Idempotent, and it
// never deletes: an issue that closed or lost the label is marked so.
import type { GithubStatus, SyncResult } from "../api.ts";
import { type Gh, ticketLabels } from "../gh.ts";
import type { TicketFacts, TicketStore } from "./store.ts";

export const TRIAGE_LABEL = "status:triage";
/** gh lists 30 issues unless told otherwise; a list this long may be cut short, so sync refuses it. */
const LIMIT = 1000;
const FIELDS = "number,title,labels,state,createdAt";

interface Issue {
  number: number;
  title: string;
  labels: { name: string }[];
  state: "OPEN" | "CLOSED";
  createdAt: string;
}

function githubStatus(issue: Issue): GithubStatus {
  if (issue.state === "CLOSED") return "closed";
  return issue.labels.some((label) => label.name === TRIAGE_LABEL) ? "open" : "unlabelled";
}

function facts(issue: Issue): TicketFacts {
  return {
    number: issue.number,
    title: issue.title,
    ...ticketLabels(issue.labels),
    github: githubStatus(issue),
    filed_at: issue.createdAt,
  };
}

async function openTriageIssues(gh: Gh): Promise<Issue[]> {
  const args = ["issue", "list", "--label", TRIAGE_LABEL, "--state", "open"];
  const issues = JSON.parse(
    await gh([...args, "--limit", String(LIMIT), "--json", FIELDS]),
  ) as Issue[];
  if (issues.length >= LIMIT) {
    throw new Error(`gh listed ${issues.length} triage issues, its limit; sync can't see them all`);
  }
  return issues;
}

/**
 * Asks GitHub for every open triage issue, then about each ticket the store still has as open
 * that the list left out (closed, or its label removed). Writes everything in one transaction,
 * after every gh call has succeeded, so a failing gh leaves the store as it was.
 */
export async function syncTickets(store: TicketStore, gh: Gh, now: Date): Promise<SyncResult> {
  const listed = await openTriageIssues(gh);
  const seen = new Set(listed.map((issue) => issue.number));
  const gone = store.tickets().filter((t) => t.github === "open" && !seen.has(t.number));
  const viewed: Issue[] = [];
  for (const { number } of gone) {
    viewed.push(JSON.parse(await gh(["issue", "view", String(number), "--json", FIELDS])));
  }
  const result: SyncResult = { added: [], updated: [], tickets: [] };
  store.transaction(() => {
    for (const issue of [...listed, ...viewed].sort((a, b) => a.number - b.number)) {
      const change = store.upsert(facts(issue), now);
      if (change !== "unchanged") result[change].push(issue.number);
    }
  });
  result.tickets = store.tickets();
  return result;
}
