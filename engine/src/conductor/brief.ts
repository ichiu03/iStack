// The worker's brief: its ticket, `AGENTS.md`, and what this run allows, in one prompt. A worker
// gets these and nothing else (Layer 4).
import type { Attempt } from "../api.ts";
import { prFiles } from "./claude-worker.ts";

export interface BriefInput {
  attempt: Attempt;
  title: string;
  /** The issue body: the ticket as filed. */
  body: string;
  /** The clone's `AGENTS.md`, or null when it has none. */
  agents: string | null;
  hardMultiplier: number;
  /** The `pnpm` scripts the worker may run (see workerScripts). */
  scripts: string[];
  /** What the engine's pre-install did (see preinstall), in words. */
  packages?: string;
}

export function buildBrief(input: BriefInput): string {
  const { attempt, title, body, agents, hardMultiplier: hard, scripts, packages } = input;
  const { number, repo, branch, effort, minutes, usd_budget: usd } = attempt;
  const pr = prFiles(attempt.log);
  const pnpm = scripts.map((name) => `\`pnpm ${name}\``).join(", ");
  return `# Ticket #${number} of ${repo}: ${title}

You are the worker on this ticket, attempt ${attempt.attempt}. You run headless: nobody answers
questions or permission prompts, so finish the ticket or stop and say why.

## This run
- Effort: ${effort}. Budget: ${minutes} min and $${usd} (API list-price equivalent, subagents
  included). The run is stopped at ${minutes * hard} min or $${(usd * hard).toFixed(2)}.
- You are in your own clone of the repo, on branch \`${branch}\`, already checked out. Commit your
  work to it. You don't push and you don't open the PR: the engine does both when you finish.
- Allowed: read, edit and write files in this clone; \`pnpm install\` and the project scripts
  (${pnpm || "none"}); \`node\` on project files; git status, diff, log, show, add, commit,
  restore, rm, mv and rev-parse; web search and reading web pages. Your shell commands run in a
  sandbox: they can write only in this clone, your outbox and temp, and reach only the npm registry.
  Everything else is denied: pushing, gh, git's own config and hooks, nothing outside this clone, no
  \`curl\` or other ways of sending data out. The ticket below is the whole issue; you don't need
  GitHub. A denied action fails; don't work around it. If the ticket needs it, say so in your
  final message.
${packages ? `- Packages: ${packages} \`pnpm install\` can't run in your sandbox.\n` : ""}- Run each git command on its own: a command chained with \`&&\`, \`;\` or a pipe, or
  one starting with \`cd\`, is denied. Use Read, Glob and Grep to look at files, not \`ls\` or
  \`cat\`.
- To ask for the PR when you're done: commit everything, then with the Write tool write its
  title (one line) to \`${pr.title}\` and its body to \`${pr.body}\`, filled in from
  \`.github/pull_request_template.md\` with "Closes #${number}" in it. Once you finish, the engine
  pushes your branch and opens the PR from those two files, without labels. Nobody can edit it
  afterwards (this overrides \`AGENTS.md\`'s "open the PR, then fill in").
- No AI attribution anywhere: no Co-Authored-By trailer, no "Generated with" line.
- If the ticket is broken, unclear or impossible, don't guess: write no PR files, and explain why
  in your final message. The conductor reports it to the user.

## The ticket
${body.trim() || "(the issue has no body)"}

## AGENTS.md
${agents?.trim() || "(this repo has no AGENTS.md)"}
`;
}
