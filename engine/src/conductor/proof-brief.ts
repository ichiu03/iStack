// The brief's part on showing that the work works: on the real app, or by running what changed, before
// the run hands in; and, for a bug, on the old version first. See docs/architecture.md, "Proof on the
// real app".
import { outbox, saidFiles } from "./claude-worker.ts";
import { PROVE, SHOWN_LIMITS } from "./evidence.ts";
import { toolGuide, toolProgram } from "./prove-tool.ts";

export interface ProofInput {
  /** The run's log (Attempt.log), and the commit it starts from. */
  log: string;
  base: string;
  /** The ticket is a bug's. */
  bug: boolean;
  /** The run changes a pull request that is open already, so its base isn't the old version. */
  fixes: boolean;
  /** What opens the repo's app: its own tool, or the engine's for a web app (toolFor). */
  tool: Tool;
}

/** The words that run a tool, and the page that says how it is used. */
export interface Tool {
  command: string;
  guide: string;
  /** The engine's own, which knows web apps and nothing of this one. */
  web: boolean;
}

/** The tool for a repo: `own` when it has PROVE, else the engine's, in the run's folder of `playbooks`. */
export const toolFor = (own: boolean, playbooks: string): Tool =>
  own
    ? {
        ...{ command: `node ${PROVE}`, web: false },
        guide: '`.claude/skills/verify-istack/SKILL.md`, "Proof in one command"',
      }
    : {
        ...{ command: `node "${toolProgram(playbooks)}"`, web: true },
        guide: `\`${toolGuide(playbooks)}\``,
      };

const mb = SHOWN_LIMITS.bytes / 1024 / 1024;

const showBug = ({ log, base, fixes, tool: { command } }: ProofInput) =>
  fixes
    ? `
### This ticket is a bug
An earlier run changed the code already, so this clone isn't the old version. Do the steps that show the bug
on your finished code, as \`bug-after\`.
`
    : `
### This ticket is a bug: show it first
Do step 1 of pstack's \`bug-fix\` playbook before you change anything:
1. Write the steps that reach the bug, ending with one that fails because of it, such as \`see <target> "<what it should say>"\`, and run them on the old version: \`${command} bug-before --at ${base} "<steps file>"\`. For a bug with nothing on screen: \`${command} bug-before --at ${base} --run node "<script>"\`, with a script in \`"${outbox(log)}"\` that exits 1 on the bug, or \`--run node --test "<test file>"\` with a test kept there; it runs in the old version's folder. Never keep that script or test in your clone: the old version doesn't have it.
2. It must fail at the step that is the bug, and for that reason. Look at the last picture or the output to be sure.
   A program, test file or module that isn't there shows nothing.
3. If it doesn't show, force it: make up what sets it off, tighten the conditions, or slow or repeat what
   races. If it still won't show, stop. Don't fix a guess: say in \`${saidFiles(log).problem}\` what you ran,
   how you tried to force it and what you saw, and ask for no PR. It costs no try.
4. After your fix, do exactly the same steps on it: \`${command} bug-after "<the same steps file>"\`. All must work.
   The PR names both, the failing one first.
`;

/** What a proof of something on screen is, for a repo's own tool and for the engine's. */
const onScreen = ({ log, tool: { command, guide, web } }: ProofInput) =>
  web
    ? `- Something on screen of a web app changed: read ${guide}. Write the steps with the Write tool to a file in
  \`"${outbox(log)}"\`, short lines (\`.txt\`) or a Playwright script (\`.mjs\`), then \`${command} <name> "<steps file>"\`.
  It starts the app in \`package.json\` on sample data of its own, does them in a real browser, films them and
  closes it. No window shows. Give that command a timeout of 10 minutes. End with a check of what came of it (\`see\`), and take a picture (\`shot <name>\`)
  of each thing the ticket promises. If this repo has a skill of its own for running its app, read that too.`
    : `- Something on screen changed: read ${guide}. Write the steps
  with the Write tool to a file in \`"${outbox(log)}"\`, then \`${command} <name> "<steps file>"\`. It opens the real
  app, does them, films them and closes it. No window shows. End with a check of what came of it (\`see\`,
  \`board\`, \`github\`), and take a picture (\`shot <name>\`) of each thing the ticket promises.`;

/** How a run shows what it did, before it hands in. */
export const proofSection = (
  input: ProofInput,
): string => `## Before you hand in the big pull request: show that it works
Once your checks pass and your work is committed, use your change the way the user will, on sample data:
${onScreen(input)}
- Nothing on screen changed: run the changed thing itself, on made-up data: \`${input.tool.command} <name> --run "<program>" ["<word>" …]\`.
- Quote every path in a command, as here: it may hold a space.
- Look at each picture yourself with the Read tool. If it isn't right, fix it and prove it again, under
  another name.
- In the PR, beside each criterion a proof shows, name its file and kind: \`<name>/video.webm\` (video),
  \`<name>/<picture>.png\` (picture) or \`<name>/output.txt\` (output). iStack keeps the files on the
  user's Mac: never commit one. Sample data only, and at most ${mb} MB for the whole run.
- If it can't be shown, because the app won't open or the samples don't reach it, say so in the PR beside
  the criterion, with what you tried, and mark it inconclusive. Never say it works on the app when you
  didn't see it.
${input.bug ? showBug(input) : ""}`;

/** What a run that goes on with an earlier one's conversation is told of it. */
export const proofAgain = ({ log, bug }: ProofInput): string =>
  `- Show that it works again before you hand in the big pull request, on your finished code. What you showed before is kept, but
  $EVIDENCE is a new, empty folder, and steps files go in \`"${outbox(log)}"\`; quote the path in a command.${bug ? "\n  For the bug: exactly the steps that showed it before, as `bug-after`." : ""}`;
