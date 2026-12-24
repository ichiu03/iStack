// A call with Alfred, in tests: a copy of the repo with the drafts folders his skill saves, and what it
// notes for the engine (typed-answers.sh). Nothing real is read: the settings are a temp folder's.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const SKILL = resolve(import.meta.dirname, "../.claude/skills/alfred");

/** A draft as the skill's ticket-schema.md has it. */
export const draftText = (title: string, goal: string) =>
  `---\ntitle: ${title}\ntype: feature\n---\n### Goal\n${goal}\n\n### Why\nBecause.\n`;

/** A copy of `repo` on GitHub, with calls in it that the engine of `settingsFile` can find. */
export async function callIn(repo: string, settingsFile: string) {
  const checkout = await mkdtemp(join(tmpdir(), "istack-call-"));
  const git = (...args: string[]) => run("git", ["-C", checkout, ...args]);
  await git("init", "-q");
  await git("remote", "add", "origin", `git@github.com:${repo}.git`);
  const env = { ...process.env, ISTACK_SETTINGS: settingsFile };
  const drafts = join(checkout, ".alfred", "drafts");
  const typedAnswersIn = async (cwd: string, ...args: string[]) =>
    (await run(join(SKILL, "typed-answers.sh"), args, { cwd, env })).stdout;
  return {
    ...{ checkout, drafts, git, typedAnswersIn },
    /** What the call runs as it opens, before each question and once an answer is used. */
    typedAnswers: (...args: string[]) => typedAnswersIn(checkout, ...args),
    /** Adds a git worktree of the copy; answers its folder. */
    async worktree(name: string) {
      const as = ["-c", "user.name=a", "-c", "user.email=a@b"];
      await git(...as, "commit", "--allow-empty", "-qm", "a");
      const tree = join(checkout, ".worktrees", name);
      await git("worktree", "add", "-q", tree);
      return tree;
    },
    /** Saves files in one of its folders, by their names. */
    async save(folder: string, files: Record<string, string>) {
      for (const [name, text] of Object.entries(files)) {
        const path = join(drafts, folder, name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, text);
      }
    },
  };
}
export type FakeCall = Awaited<ReturnType<typeof callIn>>;
