// A worker's edit of the skill that proves a change in the real app (.claude/skills/verify-<app>). Its
// recipes name buttons and words, so a change to a screen can break one, and a worker can't edit
// `.claude/`. It hands in what should change there as a draft in its outbox, and the engine puts that in the
// same pull request, as a commit of its own made in the mirror: so whoever checks the change checks both,
// and the pull request waits for the user's label, as any that changes `.claude/` does (ci/test-guard.ts).
// Untrusted: only words in the skill's own pages, each found where the draft says, never a script of it,
// and nothing that does something by itself as an agent loads the skill (noOrders). The pull request shows
// what it changes, so the user reads it before they add the label.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { plain } from "../review/plain.ts";
import { provingSkill } from "../work-skills.ts";
import { skillEditFile } from "./claude-worker.ts";
import { removeTemp } from "./delete.ts";
import { inRepo } from "./handed-in.ts";
import {
  type Clone,
  git,
  gitBytes,
  hardened,
  PR_LIMITS,
  readHanded,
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

/** What came of a draft: the commit to push, what it changed, and why it couldn't be put in. */
export interface SkillEdit {
  /** The skill's folder, when there was a draft for it. */
  skill?: string;
  tip: string;
  pages: string[];
  /** What it changes in them, as git shows it. */
  diff: string;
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

/**
 * What Claude Code reads of a page as settings: its frontmatter, which can allow tools and hook commands
 * to them. Taken as long as any reader of it might: from a first line that starts one, however it is set
 * off, to a line that is `---` and nothing else, or the whole page without one. Empty when there is none.
 */
const headerOf = (page: string) =>
  /^\s*---(?:[\s\S]*?\n---(?=\r?\n|$)|[\s\S]*)/.exec(page)?.[0] ?? "";

/**
 * What it runs as it loads a page: !`a command`, or a block of them after ```!, closed or not. With what is
 * right before it, as that can keep it from running.
 */
const COMMANDS = /[\s\S]?(?:!`+[^`]*`?|(?:`{3,}|~{3,})[^\S\n]*![\s\S]*?(?:`{3,}|~{3,}|$))/g;
/** What nobody sees in the pull request, though an agent reads it: also what turns a line round. */
const UNSEEN = /[\p{Cf}\p{Default_Ignorable_Code_Point}]|[^\P{Cc}\n\t]/gu;

/** Whether `now` has one that `was` hasn't, or has it more often. */
function hasMore(pattern: RegExp, was: string, now: string): boolean {
  const left: string[] = [...(was.match(pattern) ?? [])];
  return (now.match(pattern) ?? []).some((one) => {
    const at = left.indexOf(one);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/** Throws when a page would do something as it is loaded that it didn't, whatever words made it so. */
function noOrders(file: string, was: string, now: string): void {
  if (headerOf(now) !== headerOf(was)) throw new Error(`it changes ${file} in its header`);
  if (hasMore(COMMANDS, was, now))
    throw new Error(`it gives ${file} a command that runs as the skill loads`);
  if (hasMore(UNSEEN, was, now)) throw new Error(`it puts characters nobody can see in ${file}`);
}

/** The folder of the repo's skill, where the run's clone started; null when it has none. */
export const skillOf = ({ mirror, base }: Clone, env: NodeJS.ProcessEnv): Promise<string | null> =>
  git(
    ["-C", mirror, ...SAFE, "ls-tree", "-r", "-z", "--name-only", base, "--", ".claude/skills/"],
    hardened(env),
  )
    .then((listed) => provingSkill(listed.split("\0")))
    .catch(() => null);

/** The skill's pages in a commit, by their path in the skill, as they would read with the draft in. */
async function edited(
  { mirror, dir }: Clone,
  skill: string,
  tip: string,
  text: string,
  env: NodeJS.ProcessEnv,
): Promise<Map<string, string>> {
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const listed = await g("ls-tree", "-r", "-z", tip, "--", `${skill}/`);
  const pages = listed.split("\0").flatMap((line) => {
    const [, path] = /^100644 blob \S+\t(.+\.md)$/.exec(line) ?? [];
    return path ? [path.slice(skill.length + 1)] : [];
  });
  const changes = readChanges(text);
  noSecret(changes.flatMap((one) => Object.values(one))); // first: what is wrong with one is said in public
  const old = new Map<string, string>();
  const now = new Map<string, string>();
  for (const change of changes) {
    const { file } = change;
    if (!pages.includes(file)) throw new Error(`the skill has no page ${file.slice(0, 100)}`);
    if (!old.has(file)) old.set(file, await g("cat-file", "blob", `${tip}:${skill}/${file}`));
    const page = now.get(file) ?? (old.get(file) as string);
    now.set(file, changed(page, { ...change, new: noHome(inRepo(change.new, dir)) }));
  }
  for (const [file, page] of now) noOrders(file, old.get(file) as string, page);
  noSecret([...now.values()]);
  return now;
}

/**
 * A commit on `tip` with these pages, by whoever made `tip`, or by iStack when the run made none; `tip`
 * itself when they are the same.
 */
async function commitPages(
  { mirror, base }: Clone,
  skill: string,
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
      await g("update-index", "--cacheinfo", `100644,${blob},${skill}/${page}`);
    }
    const tree = await g("write-tree");
    if (tree === (await g("rev-parse", `${tip}^{tree}`))) return tip;
    const what = `Update the ${basename(skill)} skill for this change`;
    return await g("commit-tree", tree, "-p", tip, "-m", what);
  } finally {
    await removeTemp(index);
  }
}

/** What the commit `made` changes in the skill, as text; nothing in the repo says how it is shown. */
const diffOf = (
  { mirror }: Clone,
  skill: string,
  tip: string,
  made: string,
  env: NodeJS.ProcessEnv,
) => {
  const plainly = ["--no-color", "--no-ext-diff", "--no-textconv", "--text", "--unified=1"];
  const named = ["--src-prefix=a/", "--dst-prefix=b/"];
  const args = ["diff", ...plainly, ...named, tip, made, "--", `${skill}/`];
  return git(["-C", mirror, ...SAFE, ...args], hardened(env));
};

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
  const none: SkillEdit = { tip, pages: [], diff: "", problem: null };
  try {
    const text = await readHanded(log, skillEditFile(log), PR_LIMITS.body);
    const skill = text?.trim() ? await skillOf(clone, env) : null;
    if (!text || !skill) return none;
    none.skill = skill;
    const pages = await edited(clone, skill, tip, text, env);
    const made = await commitPages(clone, skill, tip, pages, env);
    if (made === tip) return none;
    const diff = await diffOf(clone, skill, tip, made, env);
    return { skill, tip: made, pages: [...pages.keys()], diff, problem: null };
  } catch (error) {
    return { ...none, problem: publicText(plain((error as Error).message), clone.dir) };
  }
}

const TITLE = "## The skill that proves a change in the app";
/** That part of a pull request's description, as an earlier run of the ticket left it. */
const PART = new RegExp(`\\n*^${TITLE}\\n[\\s\\S]*?(?=^## |(?![\\s\\S]))`, "gm");
/** The most characters GitHub takes as a description, less a little. */
const MOST_BODY = 65_000;

/**
 * The pull request's description with what came of the draft; as it is for a run that left none. `finish`
 * is what else is made of the worker's own words, which what the draft changes is never taken for.
 */
export function withSkillNote(
  body: string,
  edit: SkillEdit,
  finish = (own: string) => own,
): string {
  const note = skillNote(edit);
  if (!note) return finish(body);
  const own = `${finish(body.replace(PART, "\n\n")).trimEnd()}\n\n${TITLE}\n${note}\n`;
  if (!edit.diff) return own;
  const longest = Math.max(4, ...(edit.diff.match(/`+/g) ?? []).map((one) => one.length));
  const fence = "`".repeat(longest + 1);
  const whole = `${own}\n${fence}diff\n${edit.diff.trimEnd()}\n${fence}\n`;
  if (whole.length <= MOST_BODY) return whole;
  return `${own}\nWhat it changes is too long to show here: read the last commit before you add the label.\n`;
}

function skillNote({ skill, pages, problem }: SkillEdit): string {
  if (problem !== null)
    return `The agent drafted an edit of \`${skill}\` for this change, and iStack couldn't put it in: ${problem}. The skill's steps may no longer fit the app.`;
  if (!pages.length) return "";
  const names = pages.map((page) => `\`${skill}/${page}\``).join(", ");
  return `This change breaks steps of that skill, so the last commit edits ${names}. The agent drafted it, as it can't edit \`.claude/\` itself. Like any change there, it needs the \`tests-approved\` label: read what it changes first.`;
}

/** What a worker is told of it, in a repo that has the skill. */
export const skillRule = (log: string, skill: string) =>
  `- This repo has a skill that proves a change by using the app, \`${skill}\`. Its pages name
  buttons, words and places, and you can't edit them. If your change breaks a step (search its
  \`SKILL.md\` and \`features/\` for what you renamed, moved or removed), write the edit with the Write tool in
  \`${skillEditFile(log)}\`: a JSON list of \`{"file": "features/<page>.md", "old": "…", "new": "…"}\`, where
  \`old\` is copied exactly and is in that page once. Change only the steps your change breaks, never a
  page's header (between its \`---\` lines) or a command it runs as it loads: such a draft is left out. iStack
  puts it in your PR as a commit of its own, which waits for the user's label.`;
