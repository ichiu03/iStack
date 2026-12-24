// The brief's part on showing that the work works: on the real app, or by running what changed, before
// the run hands in. See docs/architecture.md, "Proof on the
// real app".
import { outbox } from "./claude-worker.ts";
import { PROVE, SHOWN_LIMITS } from "./evidence.ts";

export interface ProofInput {
  /** The run's log (Attempt.log). */
  log: string;
  /** The repo has the tool that opens its app (PROVE). */
  tool: boolean;
}

const mb = SHOWN_LIMITS.bytes / 1024 / 1024;

/** How a run shows what it did, before it hands in. */
export const proofSection = (
  input: ProofInput,
): string => `## Before you hand in: show that it works
${
  input.tool
    ? `Once your checks pass and your work is committed, use your change the way the user will, on sample data:
- Something on screen changed: read \`.claude/skills/verify-istack/SKILL.md\`, "Proof in one command". Write the steps
  with the Write tool to a file in \`${outbox(input.log)}\`, then \`node ${PROVE} <name> <steps file>\`. It opens the real
  app, does them, films them and closes it. No window shows. End with a check of what came of it (\`see\`,
  \`board\`, \`github\`), and take a picture (\`shot <name>\`) of each thing the ticket promises.
- Nothing on screen changed: run the changed thing itself: \`node ${PROVE} <name> --run <program> [words]\`.
- Look at each picture yourself with the Read tool. If it isn't right, fix it and prove it again, under
  another name.
- In the PR, beside each criterion a proof shows, name its file and kind: \`<name>/video.webm\` (video),
  \`<name>/<picture>.png\` (picture) or \`<name>/output.txt\` (output). iStack keeps the files on the
  user's Mac: never commit one. Sample data only, and at most ${mb} MB for the whole run.
- If it can't be shown, because the app won't open or the samples don't reach it, say so in the PR beside
  the criterion, with what you tried, and mark it inconclusive. Never say it works on the app when you
  didn't see it.`
    : `Once your checks pass and your work is committed, run the changed thing itself, on made-up data, and say in the PR
beside the criterion what you ran and what came out. If you can't, say so and mark it inconclusive.`
}
`;

/** What a run that goes on with an earlier one's conversation is told of it. */
export const proofAgain = ({ log, tool }: ProofInput): string =>
  tool
    ? `- Show that it works again before you hand in, on your finished code. What you showed before is kept, but
  $EVIDENCE is a new, empty folder, and steps files go in \`${outbox(log)}\`.`
    : "- Show that it works again before you hand in, on your finished code.";
