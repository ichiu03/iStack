// The worker's brief: its ticket, `AGENTS.md`, and what this run allows, in one prompt. A worker
// gets these and nothing else (Layer 4).
import type { Attempt } from "../api.ts";
import { prBodyFile } from "./claude-worker.ts";

export interface BriefInput {
  attempt: Attempt;
  title: string;
  /** The issue body: the ticket as filed. */
  body: string;
  /** The worktree's `AGENTS.md`, or null when it has none. */
  agents: string | null;
  hardMultiplier: number;
  /** The repo's `pnpm` scripts, which the worker may run. */
  scripts: string[];
}

export function buildBrief(input: BriefInput): string {
  const { attempt, title, body, agents, hardMultiplier: hard, scripts } = input;
  const { number, repo, branch, effort, minutes, usd_budget: usd } = attempt;
  const bodyFile = prBodyFile(attempt.log);
  const pnpm = scripts.map((name) => `\`pnpm ${name}\``).join(", ");
  return `# Ticket #${number} of ${repo}: ${title}

You are the worker on this ticket, attempt ${attempt.attempt}. You run headless: nobody answers
questions or permission prompts, so finish the ticket or stop and say why.

## This run
- Effort: ${effort}. Budget: ${minutes} min and $${usd} (API list-price equivalent, subagents
  included). The run is stopped at ${minutes * hard} min or $${(usd * hard).toFixed(2)}.
- You are in your own git worktree, on branch \`${branch}\`, already checked out. Commit to it and
  push only it: \`git push -u origin ${branch}\`.
- Allowed: read, edit and write files in this worktree; \`pnpm install\` and the project scripts
  (${pnpm}); \`node\` on project files; git status, diff, log, show, add, commit, restore, rm, mv
  and rev-parse; \`gh pr create\`, \`gh pr view\` and \`gh issue view\`; web search and reading web
  pages. Everything else is denied: no other branches, nothing outside this worktree, no labels,
  no \`curl\` or other ways of sending data out. A denied action fails; don't work around it. If
  the ticket needs it, say so in your final message.
- Run each git and gh command on its own: a command chained with \`&&\`, \`;\` or a pipe, or
  one starting with \`cd\`, is denied. Use Read, Glob and Grep to look at files, not \`ls\` or
  \`cat\`.
- Open one PR when you're done. Write its body with the Write tool to \`${bodyFile}\`,
  filled in from \`.github/pull_request_template.md\` with "Closes #${number}" in it, then run,
  on one line: \`gh pr create --head ${branch} --title "<title>" --body-file "${bodyFile}"\`.
  You can't edit the PR afterwards (this overrides \`AGENTS.md\`'s "then fill in"), and never add
  labels.
- No AI attribution anywhere: no Co-Authored-By trailer, no "Generated with" line.
- If the ticket is broken, unclear or impossible, don't guess: open no PR, and explain why in your
  final message. The conductor reports it to the user.

## The ticket
${body.trim() || "(the issue has no body)"}

## AGENTS.md
${agents?.trim() || "(this repo has no AGENTS.md)"}
`;
}
