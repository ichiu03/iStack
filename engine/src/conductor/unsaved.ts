// What a run's copy holds that is nowhere else: commits, on a branch or only in git's history of what was
// checked out, stashes, what a rebase, merge or cherry-pick that isn't finished set aside, changed and new
// files, ones the repo ignores but nothing makes again, folders nobody can look into, tags, and repositories
// inside it. Asked before a copy is deleted, so nothing goes that only it had: what can't be told counts as
// something. An agent wrote the copy, so it is read as harvest and saveWork (isolation.ts)
// read one: git never runs in it or with its config, only from a throwaway repo, after its git folder is
// checked. See docs/architecture.md, "Cleaning up".
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, lstat, mkdir, readdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Attempt } from "../api.ts";
import { plain } from "../review/plain.ts";
import { madeAgain } from "./commit-words.ts";
import { asideOf, type Place, remove, removeIf } from "./delete.ts";
import { filesBelow, type Mark, marksOf, printOf, shutBelow } from "./fingerprint.ts";
import {
  besideMirror,
  checkGitFiles,
  fetchFrom,
  fetchGithub,
  git,
  gitBytes,
  githubTags,
  hardened,
  type IsolationPlaces,
  innerRepos,
  mirrorOf,
  readOutboxFile,
  SAFE,
  savedRef,
} from "./isolation.ts";

/** Something that is nowhere else, which stays until the user says what becomes of it. */
export interface Held {
  /** What it is, in words for the user. */
  what: string;
  /** Names exactly what it is, down to each file's bytes: another print is another thing to ask about. */
  print: string;
}

export interface CopyCheck {
  places: Pick<IsolationPlaces, "mirrorsDir" | "remote">;
  attempt: Pick<Attempt, "repo" | "number" | "attempt" | "worktree">;
  /** Its ticket's pull requests: GitHub keeps what was in them. */
  prs: number[];
  env: NodeJS.ProcessEnv;
  /** Its ticket's saved work (savedRef) stays, so what is in it isn't only in the copy. */
  saved: boolean;
  /** An agent may have worked in it; else one that git hadn't finished making holds nothing (isHalfMade). */
  begun?: boolean;
  /** Its agent worked on another machine: the engine moved its branch on, and never its files. */
  elsewhere?: boolean;
  timeoutMs?: number;
}

/** A throwaway repo of a check is called this, in the mirrors' folder. */
export const CHECKING = /^\.checking-[0-9a-f-]{36}$/;

/** What a clone's git config holds as git and isolatedClone make it. With anything else, it isn't read. */
const OWN_CONFIG =
  /^(?:\[core\]|\t(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|hookspath) = [\w/]+|)$/i;

/** Folders that an install, a build or a test run makes again, when the repo ignores them. */
const MADE_AGAIN = new Set([
  ...["node_modules", ".pnpm-store", ".venv", "venv", "Pods"],
  ...["dist", "build", "out", "target", ".next", ".nuxt", ".svelte-kit", ".vite", "DerivedData"],
  ...[".cache", ".parcel-cache", ".turbo", ".gradle", "__pycache__"],
  ...[".pytest_cache", ".mypy_cache", ".ruff_cache"],
  ...["coverage", "test-results", "playwright-report"],
]);
/** And files. */
const FILE_MADE_AGAIN = /^(?:\.DS_Store|\.eslintcache|.+\.tsbuildinfo|.+\.pyc)$/;

const isMadeAgain = (path: string) => {
  const folders = path.split("/");
  const file = folders.pop() ?? ""; // "" for a folder, as git lists one
  return folders.some((one) => MADE_AGAIN.has(one)) || FILE_MADE_AGAIN.test(file);
};
const isPackages = (path: string) => basename(path) === "node_modules";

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
  // git would take what it can't read there for something it doesn't have.
  if ((await shutBelow(gitDir, () => true, true)).length)
    throw new Odd("not all of its git folder can be read");
}

const lines = (text: string) => text.split("\n").filter(Boolean);
const names = (text: string) => text.split("\0").filter(Boolean);
const HISTORY_LIMIT = 16 * 1024 * 1024;

/** A commit's id, but not the one that stands for none. */
const ID = /^(?!0+$)[0-9a-f]{40,64}$/;

/** The commits one of git's logs of a ref names (`<old> <new> …`), a file that is one ref, or FETCH_HEAD. */
async function commitsIn(log: string): Promise<string[]> {
  const text = await readOutboxFile(log, HISTORY_LIMIT).catch(() => {
    throw new Odd("its history can't be read");
  });
  return lines(text ?? "")
    .flatMap((line) => line.split(/[ \t]/, 2))
    .filter((one) => ID.test(one));
}

/** What git keeps in a work tree's git folder while one of these isn't finished. */
const UNFINISHED = {
  "rebase-merge": "rebase",
  "rebase-apply": "rebase",
  MERGE_HEAD: "merge",
  CHERRY_PICK_HEAD: "cherry-pick",
  REVERT_HEAD: "revert",
  sequencer: "cherry-pick",
};
/** Where it notes the changes it set aside for one (`--autostash`), which no ref or log names. */
const SET_ASIDE = ["rebase-merge/autostash", "rebase-apply/autostash", "MERGE_AUTOSTASH"];
/** And the commits one began from or is on, or a fetch brought, which may be named nowhere else either. */
const CAME_FROM = [
  "FETCH_HEAD",
  ...["ORIG_HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"],
  ...["rebase-merge/orig-head", "rebase-apply/orig-head"],
];

/** What the copy's own git has: tips of commits, stashes, and tags that are more than a commit's name. */
interface Own {
  tips: string[];
  stashes: string[];
  tags: string[];
}

/** A throwaway repo that reads the mirror's objects, and has what GitHub has now. */
class Aside {
  readonly dir: string;
  readonly mirror: string;
  readonly check: Omit<CopyCheck, "attempt"> & { attempt: Pick<Attempt, "repo" | "number"> };
  readonly ms: number;

  constructor(check: Aside["check"], dir: string) {
    this.check = check;
    this.dir = dir;
    this.mirror = mirrorOf(check.places as IsolationPlaces, check.attempt.repo);
    this.ms = check.timeoutMs ?? 120_000;
  }

  async open(): Promise<void> {
    const { places, attempt, prs, env } = this.check;
    await besideMirror(this.dir, this.mirror, env);
    await fetchGithub(this.dir, places, { repo: attempt.repo, prs }, env);
  }

  git(args: string[], more: NodeJS.ProcessEnv = {}, repo = ["-C", this.dir]): Promise<string> {
    return git([...repo, ...SAFE, ...args], { ...hardened(this.check.env), ...more }, this.ms);
  }

  /** Of these tags, by id, the ones GitHub doesn't have. */
  async missingTags(tags: string[]): Promise<string[]> {
    if (!tags.length) return [];
    const { places, attempt, env } = this.check;
    const there = await githubTags(places, attempt.repo, env);
    return [...new Set(tags)].filter((one) => !there.has(one)).toSorted();
  }

  async fed(args: string[], input: string[]): Promise<string[]> {
    const all = ["-C", this.dir, ...SAFE, ...args];
    const said = await gitBytes(all, hardened(this.check.env), this.ms, `${input.join("\n")}\n`);
    return lines(said.toString("utf8"));
  }

  /** The commits in the mirror of these refs. */
  async inMirror(...refs: string[]): Promise<string[]> {
    if (!(await lstat(join(this.mirror, "HEAD")).catch(() => null))) return [];
    const list = ["for-each-ref", "--format=%(objectname)", ...refs];
    return lines(await this.git(list, {}, ["-C", this.mirror]));
  }

  /** The ticket's saved work: the commits its tries' refs are at. */
  readonly saved = () => this.inMirror(`refs/istack/saved/${this.check.attempt.number}-*`);

  /**
   * Every commit of these that GitHub doesn't have, nor, if that stays, the ticket's saved work. One GitHub
   * has with a mention taken out of its message, or out of an earlier one's, is there (withoutMentions).
   */
  async missing(tips: string[]): Promise<string[]> {
    const github = ["for-each-ref", "--format=%(objectname)", "refs/github"];
    const known = [
      ...lines(await this.git(github)),
      ...(this.check.saved ? await this.saved() : []),
    ];
    const but = known.map((one) => `^${one}`);
    const from = ["rev-list", "--stdin", "--topo-order", "--reverse"];
    const lost = await this.fed(from, [...tips, ...but]);
    const commit = ["-C", this.dir, ...SAFE, "cat-file", "commit"];
    const again = await madeAgain(lost, (one) =>
      gitBytes([...commit, one], hardened(this.check.env), this.ms),
    );
    if (!again.size) return lost;
    const there = await this.fed(["cat-file", "--batch-check=%(objectname)"], [...again.values()]);
    const real = there.filter((line) => !line.includes(" ")); // else "<id> missing"
    if (!real.length) return lost;
    const elsewhere = new Set(await this.fed(["rev-list", "--stdin"], [...real, ...but]));
    const onGithub = new Set(real.filter((one) => !elsewhere.has(one)));
    return lost.filter((one) => !onGithub.has(again.get(one) ?? ""));
  }
}

/** One look at a copy, from a throwaway repo. */
class Look {
  readonly #copy: CopyCheck["attempt"];
  readonly #aside: Aside;

  constructor(copy: CopyCheck["attempt"], aside: Aside) {
    this.#copy = copy;
    this.#aside = aside;
  }

  get #gitDir() {
    return join(this.#copy.worktree, ".git");
  }

  /** Brings in every commit the copy's refs name, its HEAD's and stash's too, and then reads its objects. */
  async fetch(): Promise<void> {
    const { dir, ms, check } = this.#aside;
    await checkFolder(this.#gitDir);
    const all = ["+HEAD:refs/copy/HEAD", "+refs/*:refs/copy/refs/*"];
    const from = { mirror: dir, gitDir: this.#gitDir };
    await fetchFrom(from, all, check.env, ms).catch((error: Error) => {
      if (/ took over /.test(error.message)) throw error;
      throw new Odd("its commits can't be read");
    });
    // For the commits no ref names any more.
    await appendFile(
      join(dir, "objects", "info", "alternates"),
      `${join(this.#gitDir, "objects")}\n`,
    );
  }

  /** Of these, the commits that are there still, a tag as what it is of. */
  async #real(ids: string[]): Promise<string[]> {
    const ask = ["cat-file", "--batch-check=%(objectname) %(objecttype)"];
    const said = await this.#aside.fed(
      ask,
      [...new Set(ids)].map((one) => `${one}^{commit}`),
    );
    return said.flatMap((line) => (line.endsWith(" commit") ? [line.slice(0, -7)] : []));
  }

  /** Each of these for each of its work trees, by its path in the git folder. */
  async #each(names: string[]): Promise<string[]> {
    const trees = await readdir(join(this.#gitDir, "worktrees")).catch(() => []);
    const places = ["", ...trees.map((one) => join("worktrees", one))];
    return places.flatMap((place) => names.map((name) => join(place, name)));
  }

  /** Every file there is at or below these. */
  async #found(paths: string[]): Promise<string[]> {
    const found = paths.map((one) => filesBelow(this.#gitDir, one, () => true));
    return (await Promise.all(found)).flat();
  }

  /** The commits these files of git's name. */
  async #named(paths: string[]): Promise<string[]> {
    const all = [];
    for (const path of paths) all.push(...(await commitsIn(join(this.#gitDir, path))));
    return all;
  }

  /** What was begun in it and isn't finished, in words, and what git keeps of that. */
  async #unfinished(): Promise<{ begun: string[]; marks: Mark[] }> {
    const kinds = Object.entries(UNFINISHED);
    const found = await Promise.all(
      kinds.map(async ([name, what]) => ({
        what,
        files: await this.#found(await this.#each([name])),
      })),
    );
    const there = found.filter(({ files }) => files.length);
    const files = there.flatMap((one) => one.files);
    return {
      begun: [...new Set(there.map(({ what }) => what))],
      marks: await marksOf(this.#gitDir, files),
    };
  }

  async #own(): Promise<Own> {
    const refs = ["for-each-ref", "--format=%(objectname) %(refname) %(objecttype)", "refs/copy"];
    const at = lines(await this.#aside.git(refs)).map(
      (line) => line.split(" ") as [string, string, string],
    );
    // One with a message of its own, or on a file: any other is a name for a commit, as a branch is.
    const tags = at.filter(([, , type]) => type !== "commit").map(([id]) => id);
    const isStash = (name: string) => name.endsWith("refs/stash");
    const tips = at.filter(([, name]) => !isStash(name)).map(([id]) => id);
    const stashes = at.filter(([, name]) => isStash(name)).map(([id]) => id);
    // Where HEAD, the branches and the stash were.
    const logs = await this.#found(await this.#each(["logs"]));
    const were = logs.filter((log) => !isStash(log));
    tips.push(...(await this.#named([...were, ...(await this.#each(CAME_FROM))])));
    const aside = [...logs.filter(isStash), ...(await this.#each(SET_ASIDE))];
    stashes.push(...(await this.#named(aside)));
    return { tips: await this.#real(tips), stashes: await this.#real(stashes), tags };
  }

  /** The commits, stashes and tags that are nowhere else, and the names of all of them. */
  async commits(): Promise<Record<"commits" | "stashes" | "tags", number> & { ids: string[] }> {
    const { tips, stashes, tags } = await this.#own();
    const commits = await this.#aside.missing(tips);
    const ids = await this.#aside.missing([...tips, ...stashes]);
    const lost = new Set(ids);
    const only = stashes.filter((one) => lost.has(one) && !commits.includes(one));
    const named = await this.#aside.missingTags(tags);
    const all = [...ids.toSorted(), ...named];
    return { commits: commits.length, stashes: only.length, tags: named.length, ids: all };
  }

  /** The commit its files were checked out at, which its index still is; else its last one. */
  async #checkedOut(head: string): Promise<string> {
    const index = join(this.#aside.dir, "checked-out.index");
    const tree = async () => {
      await copyFile(join(this.#gitDir, "index"), index);
      return (await this.#aside.git(["write-tree"], { GIT_INDEX_FILE: index })).trim();
    };
    const at = await tree().catch(() => {
      throw new Odd("its git folder was changed");
    });
    const all = lines(await this.#aside.git(["log", "--format=%T %H", head]));
    return all.find((line) => line.startsWith(`${at} `))?.split(" ")[1] ?? head;
  }

  /**
   * The commit its files are compared with: its own last one, or the saved one that goes on from it; or,
   * for one whose agent worked elsewhere, the one the engine made it at.
   */
  async #base(): Promise<{ base: string; head: string }> {
    const aside = this.#aside;
    const head = (await aside.git(["rev-parse", "--verify", "refs/copy/HEAD^{commit}"])).trim();
    if (aside.check.elsewhere) {
      const base = await this.#checkedOut(head);
      return { base, head: base };
    }
    const [saved] = aside.check.saved ? await aside.inMirror(savedRef(this.#copy)) : [];
    if (!saved) return { base: head, head };
    const from = ["merge-base", "--is-ancestor", head, saved];
    const further = await aside.git(from).then(
      () => true,
      () => false,
    );
    return { base: further ? saved : head, head };
  }

  /**
   * Its files with changes that no commit has, new ones, and those the repo ignores that nothing makes
   * again, each by itself; the repositories inside it; and the folders that can't be looked into.
   */
  async files(): Promise<Record<"files" | "repos" | "staged" | "shut", string[]>> {
    const { worktree } = this.#copy;
    const { dir } = this.#aside;
    const { base, head } = await this.#base();
    const own = { GIT_INDEX_FILE: join(dir, "files.index") };
    const paths = [`--git-dir=${dir}`, `--work-tree=${worktree}`, "-c", "core.bare=false"];
    // Not the user's own ignore list: it would hide a file from the question.
    const ignore = ["-c", "core.excludesFile=/dev/null", "-c", "core.attributesFile=/dev/null"];
    const listed = async (...args: string[]) =>
      names(await this.#aside.git(["ls-files", "-z", ...args], own, [...paths, ...ignore]));
    await this.#aside.git(["read-tree", base], own, [...paths, ...ignore]);
    const inside = [...(await innerRepos(worktree)), ...(await this.#inSubmodules(listed))];
    const repos = [...inside, ...(await this.#keptModules())]
      .filter((one, i, all) => all.indexOf(one) === i)
      .filter((one, _, all) => !all.some((other) => one.startsWith(`${other}/`)))
      .toSorted();
    const shut = await shutBelow(worktree, (path) => path !== ".git" && !isPackages(path));
    // What is in one of these goes by that one.
    const inRepo = (path: string) =>
      [...repos, ...shut].some((one) => `${path}/`.startsWith(`${one}/`));
    const others = ["--others", "--exclude-standard"];
    const changed = await listed("--modified");
    // Packages come back with an install, also where the repo forgot to ignore them.
    const added = await listed(...others, "-x", "node_modules");
    const ignored = (await listed(...others, "--ignored", "--directory")).filter(
      (path) => !isMadeAgain(path),
    );
    const opens = (path: string) => !isMadeAgain(`${path}/`) && !inRepo(path);
    const opened = await Promise.all(ignored.map((path) => filesBelow(worktree, path, opens)));
    const loose = [...changed, ...added, ...opened.flat().filter((path) => !isMadeAgain(path))];
    const staged = await this.#staged(head, base);
    return {
      files: [...new Set(loose)].filter((path) => !inRepo(path.replace(/\/$/, ""))),
      ...{ repos, staged, shut: shut.toSorted() },
    };
  }

  /** The submodules' folders with something in them: git tells nothing of what that is. */
  async #inSubmodules(listed: (...args: string[]) => Promise<string[]>): Promise<string[]> {
    const { worktree } = this.#copy;
    const links = (await listed("--stage")).filter((one) => one.startsWith("160000 "));
    const paths = links.map((one) => one.slice(one.indexOf("\t") + 1));
    const inside = (path: string) => filesBelow(worktree, path, (one) => !isPackages(one));
    const filled = await Promise.all(paths.map(async (path) => (await inside(path)).length > 0));
    return paths.filter((_, i) => filled[i]);
  }

  /** The repositories git keeps of submodules, also of one whose folder was taken out: with its commits. */
  async #keptModules(): Promise<string[]> {
    const found = (await this.#each(["modules"])).map(async (path) => {
      const names = await readdir(join(this.#gitDir, path)).catch(() => []);
      return names.map((name) => join(".git", path, name));
    });
    return (await Promise.all(found)).flat();
  }

  /** What it had put in git's index that neither commit has: it may be in no file any more. */
  async #staged(...commits: string[]): Promise<string[]> {
    const index = join(this.#aside.dir, "staged.index");
    const from = join(this.#gitDir, "index");
    if (!(await lstat(from).catch(() => null))) return [];
    await copyFile(from, index);
    const against = async (commit: string) => {
      const diff = ["diff-index", "--cached", "--raw", "--no-abbrev", "--no-renames", "-z", commit];
      const said = await this.#aside.git(diff, { GIT_INDEX_FILE: index }).catch(() => {
        throw new Odd("its git folder was changed");
      });
      // ":<mode> <mode> <id> <id> <status>", then the path
      const parts = names(said);
      return parts.flatMap((part, i) => (i % 2 ? [`${part}\0${parts[i - 1]?.split(" ")[3]}`] : []));
    };
    const [first = [], ...more] = await Promise.all([...new Set(commits)].map(against));
    return first.filter((one) => more.every((other) => other.includes(one)));
  }

  /** All it holds that is nowhere else; null when that is nothing. */
  async holds(): Promise<Held | null> {
    const { ids, ...counts } = await this.commits();
    const { files, repos, staged, shut } = await this.files();
    const { begun, marks: state } = await this.#unfinished();
    const { worktree } = this.#copy;
    const all = [...new Set([...files, ...staged.map((one) => one.split("\0")[0] ?? "")])];
    const what = words({ ...NONE, ...counts, files: all, repos, shut, begun });
    if (!what) return null;
    const inside = repos.map((one) => filesBelow(worktree, one, (path) => !isPackages(path)));
    const loose = [...files, ...shut, ...(await Promise.all(inside)).flat()];
    const marks = await marksOf(worktree, loose);
    return { what, print: printOf({ ids, staged, marks, state }) };
  }
}

const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const MOST_NAMED = 3;

/** "a.ts, b.ts, c.ts and 1 more" */
function named(paths: string[]): string {
  const more = paths.length - MOST_NAMED;
  const first = paths.slice(0, MOST_NAMED).map((path) => plain(path, 80));
  return more > 0 ? `${first.join(", ")} and ${more} more` : first.join(", ");
}

interface Counted {
  commits: number;
  stashes: number;
  tags: number;
  files: string[];
  repos: string[];
  /** Folders that can't be looked into. */
  shut: string[];
  /** What isn't finished: "rebase". */
  begun: string[];
}
const NONE: Counted = {
  ...{ commits: 0, stashes: 0, tags: 0 },
  ...{ files: [], repos: [], shut: [], begun: [] },
};

/** What it holds is only told by the folder itself, so a yes to deleting it is one to anything in it. */
const shutWords = (shut: string[]) =>
  `${count(shut.length, "folder")} iStack can't open (${named(shut)}; ` +
  `deleting ${shut.length === 1 ? "it" : "them"} also deletes what is put in there later)`;

/** "2 commits, 1 stash and 4 changed or new files (a.ts, b.ts, c.ts and 1 more)"; "" for nothing. */
function words({ commits, stashes, tags, files, repos, shut, begun }: Counted): string {
  const parts = [
    ...(commits ? [count(commits, "commit")] : []),
    ...(stashes ? [count(stashes, "stash", "stashes")] : []),
    ...(tags ? [count(tags, "tag")] : []),
    ...(files.length ? [`${count(files.length, "changed or new file")} (${named(files)})`] : []),
    ...(repos.length
      ? [`${count(repos.length, "other repository", "other repositories")} (${named(repos)})`]
      : []),
    ...(shut.length ? [shutWords(shut)] : []),
    ...begun.map((one) => `an unfinished ${one}`),
  ];
  const last = parts.pop() ?? "";
  return parts.length ? `${parts.join(", ")} and ${last}` : last;
}

/** All that is in the git folder of a clone before its first file is checked out; git locks one with `.lock`. */
const HALF_CLONE =
  /^(?:(?:HEAD|branches|config|description|hooks|info|logs|objects|packed-refs|refs)(?:\.lock)?|index\.lock)$/;
/** And in its `objects`: it has only packs, so an object by itself was added by hand. */
const HALF_OBJECTS = /^(?:info|pack|tmp_.*)$/;

/**
 * Whether a copy that can't be read is one git was still making when its engine was killed: no file is in
 * it yet, and its git folder has nothing that a clone doesn't begin with, such as someone's commit.
 */
async function isHalfMade(copy: string): Promise<boolean> {
  const all = await readdir(copy);
  if (!all.length) return true;
  const gitDir = join(copy, ".git");
  if (all.some((name) => name !== ".git") || !(await lstat(gitDir)).isDirectory()) return false;
  if ((await shutBelow(gitDir, () => true, true)).length) return false;
  const objects = await readdir(join(gitDir, "objects")).catch(() => []);
  const own = await readdir(gitDir);
  return own.every((one) => HALF_CLONE.test(one)) && objects.every((one) => HALF_OBJECTS.test(one));
}

/** Whether anything of a run's is at `path`: a link there is removed as one, and what it names stays. */
async function isCopy(path: string): Promise<boolean> {
  const there = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return there !== null && !there.isSymbolicLink();
}

/** Does `work` with a throwaway repo, which goes after. */
async function aside<T>(check: Aside["check"], work: (aside: Aside) => Promise<T>): Promise<T> {
  const { mirrorsDir } = check.places;
  const dir = join(mirrorsDir, `.checking-${randomUUID()}`);
  await mkdir(mirrorsDir, { recursive: true, mode: 0o700 });
  try {
    const one = new Aside(check, dir);
    await one.open();
    return await work(one);
  } finally {
    await remove(dir, { in: mirrorsDir });
  }
}

/** Names all that is in a copy but its packages, down to each file's bytes: for one that can't be judged. */
export async function printOfAll(copy: string): Promise<string> {
  const all = await filesBelow(copy, ".", (path) => !isPackages(path));
  return printOf({ marks: await marksOf(copy, all) });
}

/**
 * Deletes a copy that was found to hold just `held`, unless `now` finds something else in it once it has
 * another name: a file saved since that look is seen by this one. False when it stays for that.
 */
export const removeHeld = (
  path: string,
  place: Place,
  held: Held | null,
  now: (at: string) => Promise<Held | null>,
): Promise<boolean> => removeIf(path, place, async (at) => (await now(at))?.print === held?.print);

/**
 * What the copy of a run holds that isn't on GitHub; null when there is nothing, or no copy. When the copy
 * isn't as it should be, it says that nobody can tell. Throws when it couldn't look, such as while GitHub
 * can't be reached: then nothing is known, and it must stay.
 */
export async function unsavedIn(check: CopyCheck): Promise<Held | null> {
  const { attempt } = check;
  const { worktree } = attempt;
  if (!(await isCopy(worktree))) return null;
  return aside(check, async (one) => {
    const look = new Look(attempt, one);
    try {
      await look.fetch();
      return await look.holds();
    } catch (error) {
      if (!(error instanceof Odd)) throw error;
      return unlisted(check, error);
    }
  });
}

/** The same of a copy that can't be read, for this reason: all of it, but nothing for one that isn't there or whole yet. */
async function unlisted({ attempt, begun }: CopyCheck, { message }: Odd): Promise<Held | null> {
  const { worktree } = attempt;
  // Another engine may have deleted it meanwhile (remove).
  if (!(await isCopy(worktree))) return null;
  if (begun === false && (await isHalfMade(worktree))) return null;
  return { what: `work iStack can't list, because ${message}`, print: await printOfAll(worktree) };
}

/** What the ticket's tries saved in the mirror (saveWork) that isn't on GitHub; throws as unsavedIn does. */
export async function unsavedInMirror(
  check: Omit<CopyCheck, "attempt" | "saved"> & { attempt: Pick<Attempt, "repo" | "number"> },
): Promise<Held | null> {
  return aside({ ...check, saved: false }, async (one) => {
    const saved = await one.saved();
    const ids = saved.length ? await one.missing(saved) : [];
    if (!ids.length) return null;
    return {
      what: words({ ...NONE, commits: ids.length }),
      print: printOf(ids.toSorted()),
    };
  });
}

/**
 * Clears a new run's path of what is there, such as from a store that was put back: a copy that holds
 * nothing goes, and any other is given another name (ASIDE), under which "Clean up old leftovers" lists
 * it. Answers what it did with that one, for the run's log; null when there was none. With `again` it is
 * the run's own, of an engine that is gone, whose agent works on another machine: then it throws while
 * that can't be told, as it is tried again.
 */
export async function makeRoom(
  places: IsolationPlaces,
  run: Pick<Attempt, "repo" | "number" | "attempt" | "worktree" | "fix_pr">,
  env: NodeJS.ProcessEnv,
  again = false,
): Promise<string | null> {
  const { worktree, fix_pr } = run;
  if (!(await isCopy(worktree))) {
    await remove(worktree, { in: places.workDir });
    return null;
  }
  const check = { places, prs: fix_pr ? [fix_pr] : [], env, saved: false };
  const own = again && { elsewhere: true, begun: false };
  const holds = (at: string) => unsavedIn({ ...check, attempt: { ...run, worktree: at }, ...own });
  const what = await holds(worktree).then(
    (held) => held?.what ?? null,
    (error: Error) => {
      if (again) throw error;
      return `what iStack couldn't check (${error.message})`;
    },
  );
  const place = { in: places.workDir };
  if (what === null && (await removeHeld(worktree, place, null, holds))) return null;
  const aside = asideOf(worktree);
  await rename(worktree, aside);
  const kept = what ?? "something that was only just put in it";
  return `an older copy was at its path, which holds ${kept}. It is kept: ${aside}`;
}
