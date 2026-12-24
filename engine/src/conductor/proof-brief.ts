// The brief's part on showing that the work works: on the real app, or by running what changed, before
// the run hands in; and, for a bug, on the old version first. See docs/architecture.md, "Proof on the
// real app".
import { outbox, saidFiles } from "./claude-worker.ts";
import { PROVE, SHOWN_LIMITS } from "./evidence.ts";

export interface ProofInput {
  /** The run's log (Attempt.log), and the commit it starts from. */
  log: string;
  base: string;
  /** The ticket is a bug's. */
  bug: boolean;
  /** The run changes a pull request that is open already, so its base isn't the old version. */
  fixes: boolean;
  /** The repo has the tool that opens its app (PROVE). */
  tool: boolean;
}

const mb = SHOWN_LIMITS.bytes / 1024 / 1024;

const showBug = ({ log, base, fixes, tool }: ProofInput) =>
  fixes
    ? `
### This ticket is a bug
An earlier run changed the code already, so this clone isn't the old version. Do the steps that show the bug
on your finished code, ${tool ? "as `bug-after`" : "and say what came out"}.
`
    : `
### This ticket is a bug: show it first
Do step 1 of pstack's \`bug-fix\` playbook before you change anything:
1. ${tool ? `Write the steps that reach the bug, ending with one that fails because of it, such as \`see <target> "<what it should say>"\`, and run them on the old version: \`node ${PROVE} bug-before --at ${base} "<steps file>"\`. For a bug with nothing on screen: \`node ${PROVE} bug-before --at ${base} --run node "<script>"\`, with a script in \`"${outbox(log)}"\` that exits 1 on the bug, or \`--run node --test "<test file>"\` with a test kept there; it runs in the old version's folder. Never keep that script or test in your clone: the old version doesn't have it.` : "Run something that fails because of the bug, and keep the exact command and what it printed."}
2. It must fail at the step that is the bug, and for that reason. Look at the ${tool ? "last picture or the output" : "output"} to be sure.
   A program, test file or module that isn't there shows nothing.
3. If it doesn't show, force it: make up what sets it off, tighten the conditions, or slow or repeat what
   races. If it still won't show, stop. Don't fix a guess: say in \`${saidFiles(log).problem}\` what you ran,
   how you tried to force it and what you saw, and ask for no PR. It costs no try.
4. After your fix, do exactly the same steps on it: ${tool ? `\`node ${PROVE} bug-after "<the same steps file>"\`` : "the same command"}. All must work.
   The PR names both, the failing one first.
`;

/** How a run shows what it did, before it hands in. */
export const proofSection = (
  input: ProofInput,
): string => `## Before you hand in: show that it works
${
  input.tool
    ? `Once your checks pass and your work is committed, use your change the way the user will, on sample data:
- Something on screen changed: read \`.claude/skills/verify-istack/SKILL.md\`, "Proof in one command". Write the steps
  with the Write tool to a file in \`"${outbox(input.log)}"\`, then \`node ${PROVE} <name> "<steps file>"\`. It opens the real
  app, does them, films them and closes it. No window shows. End with a check of what came of it (\`see\`,
  \`board\`, \`github\`), and take a picture (\`shot <name>\`) of each thing the ticket promises.
- Nothing on screen changed: run the changed thing itself: \`node ${PROVE} <name> --run "<program>" ["<word>" …]\`.
- Quote every path in a command, as here: it may hold a space.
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
${input.bug ? showBug(input) : ""}`;

/** What a run that goes on with an earlier one's conversation is told of it. */
export const proofAgain = ({ log, bug, tool }: ProofInput): string =>
  tool
    ? `- Show that it works again before you hand in, on your finished code. What you showed before is kept, but
  $EVIDENCE is a new, empty folder, and steps files go in \`"${outbox(log)}"\`; quote the path in a command.${bug ? "\n  For the bug: exactly the steps that showed it before, as `bug-after`." : ""}`
    : "- Show that it works again before you hand in, on your finished code.";
