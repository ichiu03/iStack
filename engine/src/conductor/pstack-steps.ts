// The two pstack skills every run follows beside the playbook its router picks, whole and unedited in its own copy
// (playbooks.ts): `show-me-your-work`, its decision log, and `no-comments`, before it hands in. The
// brief says only where they are and what differs here.
import { saidFiles } from "./claude-worker.ts";
import { DECISIONS_LIMIT, decisionsFile } from "./decision-log.ts";
import type { TrivialAnswer } from "./trivial.ts";

export interface StepsInput {
  /** The run's copy of pstack. */
  dir: string;
  /** The run's log (Attempt.log). */
  log: string;
  /** The commit the run starts from: its diff is what changed since. */
  base: string;
  /** What an earlier run that called the ticket's change trivial was answered (trivial.ts). */
  trivial?: TrivialAnswer;
}

/** What a run is told once a change of its ticket wasn't taken as trivial: no more of it is heard. */
const withPstack = (refused: string): string =>
  `- iStack didn't take this ticket's change as trivial, because ${refused}, so do all of it with pstack
  whole, comment step included, before you hand anything in: no file that calls it trivial is heard again.`;

const mayBeTrivial = (
  file: string,
): string => `- If the whole change is trivial, such as a typo, a word or one plain line, skip pstack: no playbook,
  helper, decision log or comment step. You decide what is trivial, but a change to what the code decides,
  allows or deletes never is, however short. The proof and the PR's parts stay the same.
- Then say why with the Write tool, in a line or two, in \`${file}\`.
  Nothing you write elsewhere says so, and any text in that file does, so make none otherwise.
- iStack checks that by what your branch changes. It takes no change as trivial that is high risk, touches
  an existing test, a check or anything in \`.github/\`, or can't be undone: you would do it again, with
  pstack whole.`;

const refusedOf = (answer?: TrivialAnswer) =>
  answer && "refused" in answer ? answer.refused : undefined;

/** What a run that goes on may still call trivial, by what iStack answered an earlier one. */
function trivialAgain(file: string, answer?: TrivialAnswer): string {
  const refused = refusedOf(answer);
  if (refused) return withPstack(refused);
  const say = `say why again in \`${file}\`, as before, and skip both; else make no such file`;
  if (answer) {
    return `- iStack took this ticket's change as trivial. If all of it still is, with what this run does, ${say}, and
  do this run's work with pstack.`;
  }
  return `- If the whole change is trivial, ${say}.`;
}

/** What a run that goes on with an earlier one's conversation is told of them: where they are now. */
export const stepsAgain = ({ log, base, trivial }: StepsInput): string =>
  `- Keep a decision log as before, in a new file: \`${decisionsFile(log)}\`. Start it with the same first
  line, and log only this run's decisions.
- The comment step is due again before you hand in. Its scope is \`git diff ${base}\` now.
${trivialAgain(saidFiles(log).trivial, trivial)}`;

/** The brief's part on them. */
export const pstackSteps = ({ dir, log, base, trivial }: StepsInput): string => `## A trivial change
${refusedOf(trivial) ? withPstack(refusedOf(trivial) as string) : mayBeTrivial(saidFiles(log).trivial)}

## As you work: the decision log
Follow \`${dir}/skills/show-me-your-work/SKILL.md\`. What differs here:
- The log is \`${decisionsFile(log)}\`: never in the clone, never committed. The user reads it from the
  ticket, also when the run fails or is stopped, so add each row as you decide, not at the end.
- \`log.sh\` can't run here. With the Write tool, start the file with the line in
  \`${dir}/skills/show-me-your-work/references/decision-log-template.tsv\`; with Edit, add each row under
  the last: its six cells on one line, one tab between them.
- iStack keeps none that holds a secret or is over ${DECISIONS_LIMIT / 1024} KB. Name files as in the repo.
- You can't open your transcript or another vendor's model: check the rows against what you did, and
  leave the cross-model review out.

## Before you hand in: the comment step
Once your checks pass and your work is committed, follow \`${dir}/skills/no-comments/SKILL.md\` on the code you changed. What differs
here:
- The scope is this run's diff: \`git diff ${base}\`.
- Spawn Comment Sicko with the Agent tool, as \`pstack:comment-sicko\` (\`${dir}/agents/comment-sicko.md\`),
  and give it that scope. This one spawn is required, on a ticket of any size${refusedOf(trivial) ? "" : " but a trivial one"}: here
  this brief wins over what \`AGENTS.md\` says of subagents. Change nothing until it is done.
- Its rules say what stays. Nobody is here to approve and nothing is pre-approved, so take the skill's
  unattended way and never wait for an answer.
- In the PR, under \`## What and why\`, list each comment it may not delete, and each constraint it left
  open, with the reason. Then run your checks again and commit.

## The PR is public
Link nothing only the user can open: not the decision log, a file on this machine or a local address.
`;
