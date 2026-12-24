// A worker's edit of the skill that proves a change in the real app (.claude/skills/verify-istack). Its
// recipes name buttons and words, so a change to a screen can break one, and a worker can't edit
// `.claude/`. It hands in what should change there as a draft in its outbox, and the engine puts that in the
// same pull request, as a commit of its own made in the mirror: so whoever checks the change checks both,
// and the pull request waits for the user's label, as any that changes `.claude/` does (ci/test-guard.ts).
// Untrusted: only words in the skill's own pages, each found where the draft says, never a script of it.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plain } from "../review/plain.ts";
import { PROVING_SKILL } from "../work-skills.ts";
import { skillEditFile } from "./claude-worker.ts";
import { inRepo } from "./handed-in.ts";
import {
  type Clone,
  git,
  gitBytes,
  hardened,
  PR_LIMITS,
  readOutboxFile,
  SAFE,
  SAVER,
} from "./isolation.ts";
import { publicText } from "./public-text.ts";
import { noHome } from "./review-words.ts";
import { findSecret } from "./secrets.ts";

/** One change to a page of the skill: `old` is there once, and becomes `new`. */
interface Change {
  file: string;
  old: string;
  new: string;
}

/** What came of a draft: the commit to push, the pages it changed, and why it couldn't be put in. */
export interface SkillEdit {
  tip: string;
  pages: string[];
  problem: string | null;
}

const MOST = 40;
const SHAPE = 'it isn\'t a list of {"file", "old", "new"}, each of them text';

/** The changes in a draft; throws, saying why, when it isn't one. */
function readChanges(text: string): Change[] {
  let read: unknown;
  try {
    read = JSON.parse(text);
  } catch {
    throw new Error("it isn't JSON");
  }
  if (!Array.isArray(read)) throw new Error(SHAPE);
  if (read.length > MOST) throw new Error(`it has over ${MOST} changes`);
  return read.map((one) => {
    const { file, old, new: now } = (one ?? {}) as Record<string, unknown>;
    if (typeof file !== "string" || typeof old !== "string" || typeof now !== "string" || !old)
      throw new Error(SHAPE);
    return { file, old, new: now };
  });
}

/** A page with a change made; throws unless `old` is in it exactly once. */
function changed(page: string, { file, old, new: now }: Change): string {
  const parts = page.split(old);
  if (parts.length === 2) return parts.join(now);
  const times = parts.length === 1 ? "aren't there" : "are there more than once";
  throw new Error(`the words it replaces in ${file}, "${old.slice(0, 80)}", ${times}`);
}

function noSecret(texts: string[]): void {
  const secret = findSecret(texts.join("\n"));
  if (secret) throw new Error(`it holds what looks like a secret: ${secret}`);
}

/** Whether the repo has the skill, where the run's clone started. */
export const hasSkill = ({ mirror, base }: Clone, env: NodeJS.ProcessEnv): Promise<boolean> =>
  git(["-C", mirror, ...SAFE, "cat-file", "-e", `${base}:${PROVING_SKILL}/SKILL.md`], hardened(env))
    .then(() => true)
    .catch(() => false);

/** The skill's pages in a commit, by their path in the skill, as they would read with the draft in. */
async function edited(
  { mirror, dir }: Clone,
  tip: string,
  text: string,
  env: NodeJS.ProcessEnv,
): Promise<Map<string, string>> {
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const listed = await g("ls-tree", "-r", "-z", tip, "--", `${PROVING_SKILL}/`);
  const pages = listed.split("\0").flatMap((line) => {
    const [, path] = /^100644 blob \S+\t(.+\.md)$/.exec(line) ?? [];
    return path ? [path.slice(PROVING_SKILL.length + 1)] : [];
  });
  const changes = readChanges(text);
  noSecret(changes.flatMap((one) => Object.values(one))); // first: what is wrong with one is said in public
  const now = new Map<string, string>();
  for (const change of changes) {
    const { file } = change;
    if (!pages.includes(file)) throw new Error(`the skill has no page ${file.slice(0, 100)}`);
    const was = now.get(file) ?? (await g("cat-file", "blob", `${tip}:${PROVING_SKILL}/${file}`));
    now.set(file, changed(was, { ...change, new: noHome(inRepo(change.new, dir)) }));
  }
  noSecret([...now.values()]);
  return now;
}

/**
 * A commit on `tip` with these pages, by whoever made `tip`, or by iStack when the run made none; `tip`
 * itself when they are the same.
 */
async function commitPages(
  { mirror, base }: Clone,
  tip: string,
  pages: Map<string, string>,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const index = await mkdtemp(join(tmpdir(), "istack-skill-"));
  const at = ["-C", mirror, ...SAFE];
  try {
    const [name = "", email = ""] = (
      await git([...at, "show", "-s", "--format=%an%n%ae", tip], hardened(env))
    ).split("\n");
    const author = {
      ...{ GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email },
      ...{ GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email },
    };
    const who = tip === base ? SAVER : author;
    const own = { ...hardened(env), ...who, GIT_INDEX_FILE: join(index, "index") };
    const g = async (...args: string[]) => (await git([...at, ...args], own)).trim();
    await g("read-tree", tip);
    for (const [page, text] of pages) {
      const write = [...at, "hash-object", "-w", "--stdin"];
      const blob = (await gitBytes(write, own, 120_000, text)).toString().trim();
      await g("update-index", "--cacheinfo", `100644,${blob},${PROVING_SKILL}/${page}`);
    }
    const tree = await g("write-tree");
    if (tree === (await g("rev-parse", `${tip}^{tree}`))) return tip;
    const what = "Update the verify-istack skill for this change";
    return await g("commit-tree", tree, "-p", tip, "-m", what);
  } finally {
    await rm(index, { recursive: true, force: true });
  }
}

/**
 * The run's checked commits with its draft for the skill on top, when it left one and the repo has the
 * skill. A draft that can't be put in never costs the change its pull request: `problem` says why.
 */
export async function withSkillEdit(
  clone: Clone,
  tip: string,
  log: string,
  env: NodeJS.ProcessEnv,
): Promise<SkillEdit> {
  const none = { tip, pages: [], problem: null };
  try {
    const text = await readOutboxFile(skillEditFile(log), PR_LIMITS.body);
    if (!text?.trim() || !(await hasSkill(clone, env))) return none;
    const pages = await edited(clone, tip, text, env);
    const made = await commitPages(clone, tip, pages, env);
    return made === tip ? none : { tip: made, pages: [...pages.keys()], problem: null };
  } catch (error) {
    return { ...none, problem: publicText(plain((error as Error).message), clone.dir) };
  }
}

const TITLE = "## The skill that proves a change in the app";
/** That part of a pull request's description, as an earlier run of the ticket left it. */
const PART = new RegExp(`\\n*^${TITLE}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, "m");

/** The pull request's description with what came of the draft; as it is for a run that left none. */
export function withSkillNote(body: string, edit: SkillEdit): string {
  const note = skillNote(edit);
  return note ? `${body.replace(PART, "\n\n").trimEnd()}\n\n${TITLE}\n${note}\n` : body;
}

function skillNote({ pages, problem }: SkillEdit): string {
  if (problem !== null)
    return `The agent drafted an edit of \`${PROVING_SKILL}\` for this change, and iStack couldn't put it in: ${problem}. The skill's steps may no longer fit the app.`;
  if (!pages.length) return "";
  const names = pages.map((page) => `\`${PROVING_SKILL}/${page}\``).join(", ");
  return `This change breaks steps of that skill, so the last commit edits ${names}. The agent drafted it, as it can't edit \`.claude/\` itself. Like any change there, it needs the \`tests-approved\` label.`;
}

/** What a worker is told of it, in a repo that has the skill. */
export const skillRule = (log: string) =>
  `- This repo has a skill that proves a change by using the app, \`${PROVING_SKILL}\`. Its pages name
  buttons, words and places, and you can't edit them. If your change breaks a step (search its
  \`SKILL.md\` and \`features/\` for what you renamed, moved or removed), write the edit with the Write tool in
  \`${skillEditFile(log)}\`: a JSON list of \`{"file": "features/<page>.md", "old": "…", "new": "…"}\`, where
  \`old\` is copied exactly and is in that page once. Change only the steps your change breaks. iStack
  puts it in your PR as a commit of its own, which waits for the user's label.`;
