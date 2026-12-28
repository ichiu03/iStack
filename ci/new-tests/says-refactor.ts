// Whether a PR is work where nothing should change: its title says refactor, or a ticket it closes
// is one. Runs as its own step, before any of the PR's packages or tests, since it alone has a
// token (read-only) to read the ticket with: `node ci/new-tests/says-refactor.ts`.
import { appendFileSync, readFileSync } from "node:fs";
import { githubClient, readConfig } from "../github.ts";
import type { GitHub } from "../proof-comment.ts";

export interface PullWords {
  title: string;
  body: string | null;
}

interface Ticket {
  title: string;
  labels: { name: string }[];
}

const REFACTOR = /\brefactor/i;
const CLOSES = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi;

/** The tickets a PR's description says it closes, leaving out the template's comments. */
export const closes = (body: string | null): string[] =>
  [...(body ?? "").replace(/<!--[\s\S]*?-->/g, "").matchAll(CLOSES)].map(([, number]) => number);

const isRefactor = ({ title, labels }: Ticket) =>
  REFACTOR.test(title) || labels.some(({ name }) => name === "type:refactor");

/** Who says so, in this script's own words (none of the PR's), or null when nobody does. */
export async function saysRefactor(
  github: GitHub,
  repo: string,
  pull: PullWords,
): Promise<string | null> {
  if (REFACTOR.test(pull.title)) return "the PR's title says refactor";
  for (const number of closes(pull.body)) {
    // A ticket that can't be read says nothing, which leaves the stricter rule in place.
    const ticket = await github.get<Ticket>(`/repos/${repo}/issues/${number}`).catch(() => null);
    if (ticket && isRefactor(ticket)) return `ticket ${number} is a refactor`;
  }
  return null;
}

if (import.meta.main) {
  const { api, token, site } = readConfig(process.env);
  const { GITHUB_EVENT_PATH: event = "", GITHUB_OUTPUT: output = "" } = process.env;
  const pull = JSON.parse(readFileSync(event, "utf8")).pull_request as PullWords;
  const unchanged = await saysRefactor(githubClient(api, token), site.repo, pull);
  console.log(
    unchanged ? `Nothing should change: ${unchanged}.` : "This PR should change something.",
  );
  appendFileSync(output, `unchanged=${unchanged ?? ""}\n`);
}
