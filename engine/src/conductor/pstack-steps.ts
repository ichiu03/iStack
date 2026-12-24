// The two pstack skills every run follows beside its playbook, whole and unedited in its own copy
// (playbooks.ts): `show-me-your-work`, its decision log, and `no-comments`, before it hands in. The
// brief says only where they are and what differs here. And the PR's text as it may be public.
import { DECISIONS_LIMIT, decisionsFile } from "./decision-log.ts";
import { noHome } from "./handed-in.ts";

export interface StepsInput {
  /** The run's copy of pstack. */
  dir: string;
  /** The run's log (Attempt.log). */
  log: string;
  /** The commit the run starts from: what it changes since is its own. */
  base: string;
}

/** The brief's part on them. */
export const pstackSteps = ({
  dir,
  log,
  base,
}: StepsInput): string => `## As you work: the decision log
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
- The scope is only the lines this run wrote: \`git diff ${base}\`. No other comment is touched, not even
  one beside your lines.
- Spawn Comment Sicko with the Agent tool: have it follow \`${dir}/agents/comment-sicko.md\` and give it
  that scope.
- Its rules say what stays. Nobody is here to approve and nothing is pre-approved, so take the skill's
  unattended way and never wait for an answer.
- In the PR, under \`## What and why\`, list each comment it may not delete, and each constraint it left
  open, with the reason. Then run your checks again and commit.

## The PR is public
Link nothing only the user can open: not the decision log, a file on this machine or a local address.
`;

/** A markdown link to something on this machine: a file, by its path or URL, or a local server. */
const LOCAL_LINK =
  /!?\[([^\][\n]{0,300})\]\(<?(?:file:|~\/|\/(?:Users|home|root|private|var|tmp)\/|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])[:/])[^)\n]{0,2000}\)/gi;

/**
 * A PR's title or body as it may be public: a file of the run's clone named as in the repo, no home
 * folder, and the words of a link to this machine without the link.
 */
export const publicText = (text: string, clone: string): string =>
  noHome(text.replaceAll(`${clone}/`, "")).replace(LOCAL_LINK, "$1");
