// What a run's copy holds that is nowhere else: commits, stashed work, changed files and new ones that
// the repo doesn't ignore. Asked before a copy is deleted, so nothing goes that only it had. An agent
// wrote the copy, so it is read as harvest and saveWork (isolation.ts) read one: git never runs in it or
// with its config, only from a throwaway repo, after its git folder is checked. See
// docs/architecture.md, "Cleaning up".
import { randomUUID } from "node:crypto";
import { copyFile, lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { Attempt } from "../api.ts";
import type { Gh } from "../gh.ts";
import { plain } from "../review/plain.ts";
import { remove } from "./delete.ts";
import {
  besideMirror,
  checkGitFiles,
  fetchFrom,
  git,
  gitBytes,
  hardened,
  type IsolationPlaces,
  mirrorOf,
  readOutboxFile,
  SAFE,
  SAVED_TAG,
  savedRef,
} from "./isolation.ts";

export interface CopyCheck {
  places: Pick<IsolationPlaces, "mirrorsDir">;
  attempt: Pick<Attempt, "repo" | "number" | "attempt" | "worktree">;
  env: NodeJS.ProcessEnv;
  gh: Gh;
  /** Its ticket's saved work (savedRef) stays, so what is in it isn't only in the copy. */
  saved: boolean;
  /** An agent may have worked in it; else one git hadn't finished making holds nothing. */
  begun?: boolean;
  timeoutMs?: number;
}

/** A throwaway repo of a check is called this, in the mirrors' folder. */
export const CHECKING = /^\.checking-[0-9a-f-]{36}$/;

/** What a clone's git config holds as git and isolatedClone make it. With anything else, it isn't read. */
const OWN_CONFIG =
  /^(?:\[core\]|\t(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|hookspath) = [\w/]+|)$/i;

/** The copy isn't as git and iStack left it: why what is in it can't be told. */
class Odd extends Error {}

/** Refuses a git folder that git may not read; `Odd` says why. */
async function checkFolder(gitDir: string): Promise<void> {
  if (!(await lstat(gitDir).catch(() => null))?.isDirectory())
    throw new Odd("its git folder is gone");
  const config = await readOutboxFile(join(gitDir, "config"), 64 * 1024).catch(() => null);
  const own = config?.split("\n").every((line) => OWN_CONFIG.test(line));
  if (!own) throw new Odd("its git settings were changed");
  await checkGitFiles(gitDir).catch(() => {
    throw new Odd("its git folder was changed");
  });
}

/** Whether GitHub has this commit of the repo. Throws when it can't be asked. */
async function isOnGithub(gh: Gh, repo: string, commit: string): Promise<boolean> {
  try {
    const said = await gh(["api", `repos/${repo}/commits/${commit}`, "--jq", ".sha"]);
    return said.trim() === commit;
  } catch (error) {
    if (/HTTP 404|HTTP 422|No commit found/i.test((error as Error).message)) return false;
    throw error;
  }
}

const lines = (text: string) => text.split("\n").filter(Boolean);
const names = (text: string) => text.split("\0").filter(Boolean);

/** One look at a copy, from the throwaway repo at `dir`. */
class Look {
  readonly #check: CopyCheck;
  readonly #dir: string;
  readonly #mirror: string;
  readonly #ms: number;

  constructor(check: CopyCheck, dir: string) {
    this.#check = check;
    this.#dir = dir;
    this.#mirror = mirrorOf(check.places as IsolationPlaces, check.attempt.repo);
    this.#ms = check.timeoutMs ?? 120_000;
  }

  #git(args: string[], more: NodeJS.ProcessEnv = {}, repo = ["-C", this.#dir]): Promise<string> {
    return git([...repo, ...SAFE, ...args], { ...hardened(this.#check.env), ...more }, this.#ms);
  }

  /** Brings in every commit the copy names: its HEAD, branches, stash and tags. */
  async fetch(): Promise<void> {
    const { env, attempt } = this.#check;
    const gitDir = join(attempt.worktree, ".git");
    await checkFolder(gitDir);
    await besideMirror(this.#dir, this.#mirror, env);
    const all = ["+HEAD:refs/copy/HEAD", "+refs/*:refs/copy/refs/*"];
    await fetchFrom({ mirror: this.#dir, gitDir }, all, env, this.#ms).catch((error: Error) => {
      if (/ took over /.test(error.message)) throw error;
      throw new Odd("its commits can't be read");
    });
  }

  /** The commits in the mirror of these refs. */
  async #inMirror(...refs: string[]): Promise<string[]> {
    if (!(await lstat(join(this.#mirror, "HEAD")).catch(() => null))) return [];
    const list = ["for-each-ref", "--format=%(objectname)", ...refs];
    return lines(await this.#git(list, {}, ["-C", this.#mirror]));
  }

  /** How many commits of these are in none of `known`. */
  async #count(commits: string[], known: string[]): Promise<number> {
    const input = [...commits, ...known.map((one) => `^${one}`), ""].join("\n");
    const args = ["-C", this.#dir, ...SAFE, "rev-list", "--count", "--stdin"];
    const said = await gitBytes(args, hardened(this.#check.env), this.#ms, input);
    return Number(said.toString("utf8").trim());
  }

  /** How many of its commits neither GitHub nor, if that stays, its ticket's saved work has. */
  async commits(): Promise<number> {
    const { attempt, gh, saved } = this.#check;
    const kept = await this.#inMirror(`refs/istack/saved/${attempt.number}-*`);
    const known = [...(await this.#inMirror("refs/heads")), ...(saved ? kept : [])];
    const refs = ["for-each-ref", "--format=%(objectname) %(refname)", "refs/copy"];
    const tips = new Set(
      lines(await this.#git(refs)).flatMap((line) => {
        const [commit = "", ref] = line.split(" ");
        // An earlier try's saved work, which iStack put there itself (bringSaved).
        const ours = ref === `refs/copy/refs/tags/${SAVED_TAG}` && kept.includes(commit);
        return ours ? [] : [commit];
      }),
    );
    for (const tip of tips) {
      if ((await this.#count([tip], known)) === 0) continue;
      if (await isOnGithub(gh, attempt.repo, tip)) known.push(tip);
    }
    return this.#count([...tips], known);
  }

  /** The commit its files are compared with: its own last one, or the saved one that goes on from it. */
  async #base(): Promise<{ base: string; head: string }> {
    const head = (await this.#git(["rev-parse", "--verify", "refs/copy/HEAD^{commit}"])).trim();
    const [saved] = this.#check.saved ? await this.#inMirror(savedRef(this.#check.attempt)) : [];
    if (!saved) return { base: head, head };
    const from = ["merge-base", "--is-ancestor", head, saved];
    const further = await this.#git(from).then(
      () => true,
      () => false,
    );
    return { base: further ? saved : head, head };
  }

  /** Its files with changes that no commit has, and new ones the repo doesn't ignore. */
  async files(): Promise<string[]> {
    const { worktree } = this.#check.attempt;
    const { base, head } = await this.#base();
    const own = { GIT_INDEX_FILE: join(this.#dir, "files.index") };
    const paths = [`--git-dir=${this.#dir}`, `--work-tree=${worktree}`, "-c", "core.bare=false"];
    // Not the user's own ignore list: it would hide a file from the question.
    const ignore = ["-c", "core.excludesFile=/dev/null", "-c", "core.attributesFile=/dev/null"];
    const g = (...args: string[]) => this.#git(args, own, [...paths, ...ignore]);
    await g("read-tree", base);
    const changed = names(await g("ls-files", "-z", "--modified"));
    const others = ["--others", "--exclude-standard", "--directory", "--no-empty-directory"];
    // Packages come back with an install, also where the repo forgot to ignore them.
    const added = names(await g("ls-files", "-z", ...others)).filter(
      (path) => !path.split("/").includes("node_modules"),
    );
    const staged = base === head ? await this.#staged(head) : [];
    return [...new Set([...changed, ...added, ...staged])];
  }

  /** What it had put in git's index: it may be in no file any more. */
  async #staged(head: string): Promise<string[]> {
    const index = join(this.#dir, "staged.index");
    const from = join(this.#check.attempt.worktree, ".git", "index");
    if (!(await lstat(from).catch(() => null))) return [];
    await copyFile(from, index);
    const diff = ["diff-index", "--cached", "--name-only", "--no-renames", "-z", head];
    return this.#git(diff, { GIT_INDEX_FILE: index }).then(names, () => {
      throw new Odd("its git folder was changed");
    });
  }
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const MOST_NAMED = 3;

/** "2 commits and 4 changed or new files (a.ts, b.ts, c.ts and 1 more)". */
function words(commits: number, files: string[]): string {
  const more = files.length - MOST_NAMED;
  const named = files.slice(0, MOST_NAMED).map((path) => plain(path, 80));
  const listed = more > 0 ? `${named.join(", ")} and ${more} more` : named.join(", ");
  return [
    ...(commits ? [count(commits, "commit")] : []),
    ...(files.length ? [`${count(files.length, "changed or new file")} (${listed})`] : []),
  ].join(" and ");
}

/**
 * What the copy of a run holds that isn't on GitHub, in words for the user; null when there is nothing, or
 * no copy. When the copy isn't as it should be, it says that nobody can tell. Throws when it couldn't
 * look, such as while GitHub can't be reached: then nothing is known, and it must stay.
 */
export async function unsavedIn(check: CopyCheck): Promise<string | null> {
  const there = await lstat(check.attempt.worktree).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!there || there.isSymbolicLink()) return null; // a link is removed as one; what it names stays
  const { mirrorsDir } = check.places;
  const dir = join(mirrorsDir, `.checking-${randomUUID()}`);
  await mkdir(mirrorsDir, { recursive: true, mode: 0o700 });
  const look = new Look(check, dir);
  try {
    await look.fetch();
    return words(await look.commits(), await look.files()) || null;
  } catch (error) {
    if (!(error instanceof Odd)) throw error;
    if (check.begun === false) return null;
    return `work iStack can't list, because ${error.message}`;
  } finally {
    await remove(dir, { in: mirrorsDir });
  }
}
