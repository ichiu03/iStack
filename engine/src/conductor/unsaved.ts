// What a run's copy holds that is nowhere else: commits, on a branch or only in git's history of what was
// checked out, stashes, what a rebase, merge or cherry-pick that isn't finished set aside, changed and new
// files, ones the repo ignores but nothing makes again, folders nobody can look into, tags, repositories
// inside it, and work trees made from it. Asked before a copy is deleted, so nothing goes that only it had:
// it holds nothing only when all of it was read and is known to be harmless, and what can't be told, for an
// error too, counts as something. An agent wrote the copy, so it is read as harvest and saveWork (isolation.ts)
// read one: git never runs in it or with its config, only from a throwaway repo, after its git folder is
// checked. See docs/architecture.md, "Cleaning up".
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, lstat, mkdir, readdir, rename } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Attempt } from "../api.ts";
import { plain } from "../review/plain.ts";
import { madeAgain } from "./commit-words.ts";
import { asideOf, type Place, remove, removeIf } from "./delete.ts";
import { filesBelow, isUnseen, type Mark, marksOf, printOf, shutBelow } from "./fingerprint.ts";
import { checkFolder, inside, notGits, Odd, type Tree, there, treesOf } from "./git-folder.ts";
import {
  besideMirror,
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
  readUntrusted,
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

/** What `git ls-files -t --stage --modified --others` lists: changed files, new ones, and submodules. */
function byTag(listed: string[]): Record<"changed" | "added" | "links", string[]> {
  const of = (starts: string) => listed.filter((one) => one.startsWith(starts));
  const path = (one: string) => one.slice(one.indexOf("\t") + 1); // "C <mode> <id> <stage>", then the path
  return {
    changed: of("C ").map(path),
    added: of("? ").map((one) => one.slice(2)),
    links: of("H 160000 ").map(path),
  };
}

const lines = (text: string) => text.split("\n").filter(Boolean);
const names = (text: string) => text.split("\0").filter(Boolean);
const HISTORY_LIMIT = 16 * 1024 * 1024;

/** A commit's id, but not the one that stands for none. */
const ID = /^(?!0+$)[0-9a-f]{40,64}$/;
/** How each line begins of the files git keeps those in; a work tree's HEAD may be on a branch. */
const NAMES_ONE = /^(?:[0-9a-f]{40,64}(?:[ \t]|$)|ref: )/;

/** The commits one of git's logs of a ref names (`<old> <new> …`), a file that is one ref, or FETCH_HEAD. */
async function commitsIn(log: string): Promise<string[]> {
  const text = await readOutboxFile(log, HISTORY_LIMIT).catch(() => {
    throw new Odd("its history can't be read");
  });
  const all = lines(text ?? "");
  if (!all.every((line) => NAMES_ONE.test(line))) throw new Odd("its history was changed");
  return all.flatMap((line) => line.split(/[ \t]/, 2)).filter((one) => ID.test(one));
}

/** What git keeps in a work tree's git folder while one of these isn't finished. */
const UNFINISHED = {
  "rebase-merge": "rebase",
  "rebase-apply": "rebase",
  MERGE_HEAD: "merge",
  CHERRY_PICK_HEAD: "cherry-pick",
  REVERT_HEAD: "revert",
  sequencer: "cherry-pick",
  BISECT_LOG: "bisect",
};
/** Where it notes the changes it set aside for one (`--autostash`), which no ref or log names. */
const SET_ASIDE = ["rebase-merge/autostash", "rebase-apply/autostash", "MERGE_AUTOSTASH"];
/** And the commits one began from or is on, or a fetch brought, which may be named nowhere else either. */
const CAME_FROM = [
  "FETCH_HEAD",
  ...["ORIG_HEAD", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"],
  ...["rebase-merge/orig-head", "rebase-apply/orig-head"],
];
/** Where a work tree made from the copy is, on no branch maybe, and refs only it has: a fetch brings neither. */
const OF_ONE_TREE = ["HEAD", "refs"];

/** What the copy's own git has: tips of commits, stashes, and tags that are more than a commit's name. */
interface Own {
  tips: string[];
  stashes: string[];
  tags: string[];
}

/** What git says when it passes over something it can't read, and goes on as if that weren't there. */
const COMPLAINT = /^(?:warning|error|fatal): /;
/** The path it says that of, up to its end or to where git cuts what it says. */
const PASSED_OVER = /'(.*)'|'(.*)$/;

/** What it says that of when it can't read what the repo ignores (a link, say): then it only lists more. */
const RULES = /(?:^|\/)\.git(?:ignore|attributes)$/;

/** Does these at the same time, and once all have ended answers theirs, or throws what the first of them did. */
async function together<T extends unknown[]>(
  ...work: { [K in keyof T]: Promise<T[K]> }
): Promise<T> {
  const failed = (await Promise.allSettled(work)).find((one) => one.status === "rejected");
  if (failed) throw failed.reason;
  return Promise.all(work) as Promise<T>;
}

/** What a ref is at: a commit's id, or a tag's or a file's. */
interface Ref {
  id: string;
  name: string;
  type: string;
}

/** A throwaway repo that reads the mirror's objects, and has what GitHub has now. */
class Aside {
  readonly dir: string;
  readonly mirror: string;
  readonly check: Omit<CopyCheck, "attempt"> & { attempt: Pick<Attempt, "repo" | "number"> };
  readonly ms: number;
  /** All git complained of so far. */
  readonly complaints: string[] = [];
  #refs?: Promise<Ref[]>;
  #saved?: Promise<Ref[]>;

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

  readonly heard = (said: string): void => {
    // A mirror that is gone is no loss: what is only in the copy is then missing on GitHub.
    const noMirror = (line: string) => line.endsWith(` ${join(this.mirror, "objects")}`);
    const all = lines(said).filter((line) => COMPLAINT.test(line) && !noMirror(line));
    this.complaints.push(...all);
  };

  /** What git runs with: its words in English, for COMPLAINT. */
  get env(): NodeJS.ProcessEnv {
    return { ...hardened(this.check.env), LC_ALL: "C" };
  }

  /** For git that only reads what is on this disk: when that fails, it is for something in the copy. */
  readonly #failed = (error: Error): never => {
    if (/ took over /.test(error.message)) throw error;
    throw new Odd("git can't read all of it");
  };

  git(args: string[], more: NodeJS.ProcessEnv = {}, repo = ["-C", this.dir]): Promise<string> {
    const env = { ...this.env, ...more };
    const all = [...repo, ...SAFE, ...args];
    return git(all, env, this.ms, undefined, this.heard).catch(this.#failed);
  }

  /** Of these tags, by id, the ones GitHub doesn't have. */
  async missingTags(tags: string[]): Promise<string[]> {
    if (!tags.length) return [];
    const { places, attempt, env } = this.check;
    const there = await githubTags(places, attempt.repo, env);
    return [...new Set(tags)].filter((one) => !there.has(one)).toSorted();
  }

  async fed(args: string[], input: string[] | Buffer, repo = this.dir): Promise<string[]> {
    const all = ["-C", repo, ...SAFE, ...args];
    const text = Array.isArray(input) ? `${input.join("\n")}\n` : input;
    const said = gitBytes(all, this.env, this.ms, text, undefined, this.heard);
    return lines((await said.catch(this.#failed)).toString("utf8"));
  }

  async #refsOf(repo: string, ...refs: string[]): Promise<Ref[]> {
    const list = ["for-each-ref", "--format=%(objectname) %(refname) %(objecttype)", ...refs];
    return lines(await this.git(list, {}, ["-C", repo])).map((line) => {
      const [id = "", name = "", type = ""] = line.split(" ");
      return { id, name, type };
    });
  }

  /**
   * GitHub's refs (`refs/github/…`) and the copy's (`refs/copy/…`), as fetched. Asked once, after all that
   * is fetched: nothing else ever writes to this repo.
   */
  refs(): Promise<Ref[]> {
    this.#refs ??= this.#refsOf(this.dir, "refs/github", "refs/copy");
    return this.#refs;
  }

  /** The refs of the ticket's saved work in the mirror, asked once a look. */
  saved(): Promise<Ref[]> {
    this.#saved ??= (async () => {
      if (!(await isThere(join(this.mirror, "HEAD")))) return [];
      return this.#refsOf(this.mirror, `refs/istack/saved/${this.check.attempt.number}-*`);
    })();
    return this.#saved;
  }

  /**
   * Every commit of these that GitHub doesn't have, nor, if that stays, the ticket's saved work. One GitHub
   * has with a mention taken out of its message, or out of an earlier one's, is there (withoutMentions).
   */
  async missing(tips: string[]): Promise<string[]> {
    const github = (await this.refs()).filter(({ name }) => name.startsWith("refs/github/"));
    const known = [...github, ...(this.check.saved ? await this.saved() : [])];
    const but = known.map(({ id }) => `^${id}`);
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
    await checkFolder(this.#copy.worktree, named);
    const all = ["+HEAD:refs/copy/HEAD", "+refs/*:refs/copy/refs/*"];
    const from = { mirror: dir, gitDir: this.#gitDir };
    const env = { ...check.env, LC_ALL: "C" };
    await fetchFrom(from, all, env, ms, this.#aside.heard).catch((error: Error) => {
      if (/ took over /.test(error.message)) throw error;
      throw new Odd("its commits can't be read");
    });
    // git leaves out a ref it can't read, or whose commit it can't.
    if (this.#aside.complaints.length) throw new Odd("not all of its commits can be read");
    // For the commits no ref names any more.
    await appendFile(
      join(dir, "objects", "info", "alternates"),
      `${join(this.#gitDir, "objects")}\n`,
    );
  }

  /**
   * What these are, by what each was asked by: an id, a ref, or `<id>^{}`, for a tag what it is of. Of one
   * that has gone from the copy too, nothing: it can't be lost with it.
   */
  async #kinds(asked: string[]): Promise<Map<string, { id: string; type: string }>> {
    const all = [...new Set(asked)];
    const ask = ["cat-file", "--batch-check=%(objectname) %(objecttype)"];
    const said = all.length ? await this.#aside.fed(ask, all) : [];
    if (said.length !== all.length) throw new Odd("git can't read all of it");
    const there = all.flatMap((one, i) => {
      const [id = "", type = ""] = said[i]?.split(" ") ?? [];
      return type === "missing" ? [] : [[one, { id, type }] as const];
    });
    return new Map(there);
  }

  /** What git keeps of each work tree made from it, by its path in the git folder. */
  async #kept(): Promise<string[]> {
    const names = await inside(join(this.#gitDir, "worktrees"));
    return names.toSorted().map((one) => join("worktrees", one));
  }

  /** Each of these for each of its work trees, its own first, by its path in the git folder. */
  async #each(names: string[]): Promise<string[]> {
    return ["", ...(await this.#kept())].flatMap((place) => names.map((name) => join(place, name)));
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
    const at = (await this.#aside.refs()).filter(({ name }) => name.startsWith("refs/copy/"));
    // One with a message of its own, or on a file: any other is a name for a commit, as a branch is.
    const tags = at.filter(({ type }) => type !== "commit").map(({ id }) => id);
    const isStash = (name: string) => name.endsWith("refs/stash");
    const tips = at.filter(({ name }) => !isStash(name)).map(({ id }) => id);
    const stashes = at.filter(({ name }) => isStash(name)).map(({ id }) => id);
    // Where HEAD, the branches and the stash were.
    const logs = await this.#found(await this.#each(["logs"]));
    const were = logs.filter((log) => !isStash(log));
    const of = (await this.#kept()).flatMap((one) => OF_ONE_TREE.map((name) => join(one, name)));
    const more = [...(await this.#each(CAME_FROM)), ...(await this.#found(of))];
    const ids = await this.#named([...were, ...more]);
    tips.push(...ids);
    const aside = [...logs.filter(isStash), ...(await this.#each(SET_ASIDE))];
    stashes.push(...(await this.#named(aside)));
    const peeled = (id: string) => `${id}^{}`;
    const kinds = await this.#kinds([...ids, ...[...tips, ...stashes].map(peeled)]);
    // A tag or a file that was fetched by its name is in FETCH_HEAD only.
    tags.push(...ids.filter((id) => (kinds.get(id)?.type ?? "commit") !== "commit"));
    const commits = (all: string[]) => {
      const real = all.flatMap((one) => kinds.get(peeled(one)) ?? []);
      return [...new Set(real.filter(({ type }) => type === "commit").map(({ id }) => id))];
    };
    return { tips: commits(tips), stashes: commits(stashes), tags };
  }

  /** The commits, stashes and tags that are nowhere else, and the names of all of them. */
  async commits(): Promise<Record<"commits" | "stashes" | "tags", number> & { ids: string[] }> {
    const { tips, stashes, tags } = await this.#own();
    const commits = await this.#aside.missing(tips);
    const ids = stashes.length ? await this.#aside.missing([...tips, ...stashes]) : commits;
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
    const at = (await aside.refs()).find(({ name }) => name === "refs/copy/HEAD");
    if (at?.type !== "commit") throw new Odd("its commits can't be read");
    const head = at.id;
    if (aside.check.elsewhere) {
      const base = await this.#checkedOut(head);
      return { base, head: base };
    }
    const own = savedRef(this.#copy);
    const kept = aside.check.saved ? await aside.saved() : [];
    const saved = kept.find(({ name }) => name === own)?.id;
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
   * again, each by itself; the repositories inside it; and the folders that can't be looked into, or hold
   * what can't be seen.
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
    const others = ["--others", "--exclude-standard"];
    const [inner, tracked, modules, shut, unlisted, staged] = await together(
      innerRepos(worktree),
      // Packages come back with an install, also where the repo forgot to ignore them. A file of that name doesn't.
      listed("-t", "--stage", "--modified", ...others, "-x", "node_modules/").then(byTag),
      this.#keptModules(),
      shutBelow(worktree, (path) => path !== ".git" && !isPackages(path)),
      listed(...others, "--ignored", "--directory"),
      this.#staged(head, base),
    );
    const { changed, added, links } = tracked;
    const repos = [...inner, ...(await this.#filled(links)), ...modules]
      .filter((one, i, all) => all.indexOf(one) === i)
      .filter((one, _, all) => !all.some((other) => one.startsWith(`${other}/`)))
      .toSorted();
    // What is in one of these goes by that one.
    const inRepo = (path: string) =>
      [...repos, ...shut].some((one) => `${path}/`.startsWith(`${one}/`));
    const ignored = unlisted.filter((path) => !isMadeAgain(path));
    const opens = (path: string) => !isMadeAgain(`${path}/`) && !inRepo(path);
    const opened = await Promise.all(ignored.map((path) => filesBelow(worktree, path, opens)));
    const loose = [...changed, ...added, ...opened.flat().filter((path) => !isMadeAgain(path))];
    const files = [...new Set(loose)].filter((path) => !inRepo(path.replace(/\/$/, "")));
    shut.push(...(await this.#unseen(files)));
    return { files, repos, staged, shut: oneEach(shut) };
  }

  /** The folders of those files that git lists and this program can't see: by a path too long, or no text. */
  async #unseen(files: string[]): Promise<string[]> {
    const { worktree } = this.#copy;
    const isIt = (path: string) => path.includes("\ufffd") || isUnseen(join(worktree, path));
    const unseen = await Promise.all(files.map(isIt));
    return files.flatMap((path, i) => (unseen[i] ? [dirname(path)] : []));
  }

  /** Refuses the copy when git passed over anything in it but what is `shut`, and so asked about, or packages. */
  #checkPassedOver(shut: string[]): void {
    const isTold = (line: string) => {
      const [, path, cut] = PASSED_OVER.exec(line) ?? [];
      const at = path ?? cut;
      if (at === undefined) return false;
      if (RULES.test(at)) return true;
      const isIn = (one: string) =>
        `${at}/`.startsWith(`${one}/`) || (cut !== undefined && one.startsWith(cut));
      return at.split("/").some(isPackages) || shut.some(isIn);
    };
    if (!this.#aside.complaints.every(isTold)) throw new Odd("git can't read all of it");
  }

  /** Of these submodules' folders, those with something in them: git tells nothing of what that is. */
  async #filled(paths: string[]): Promise<string[]> {
    const { worktree } = this.#copy;
    const below = (path: string) => filesBelow(worktree, path, (one) => !isPackages(one));
    const filled = await Promise.all(paths.map(async (path) => (await below(path)).length > 0));
    return paths.filter((_, i) => filled[i]);
  }

  /** The repositories git keeps of submodules, also of one whose folder was taken out: with its commits. */
  async #keptModules(): Promise<string[]> {
    const found = (await this.#each(["modules"])).map(async (path) => {
      const names = await inside(join(this.#gitDir, path));
      return names.map((name) => join(".git", path, name));
    });
    return (await Promise.all(found)).flat();
  }

  /** The commit that a work tree made from it is on; for one on a branch that is gone, `else`. */
  async #headOf(kept: string, other: string): Promise<string> {
    const text = await readOutboxFile(join(this.#gitDir, kept, "HEAD"), 4096).catch(() => null);
    const at = text?.trim().replace(/^ref: /, "refs/copy/") ?? "";
    const head = at ? (await this.#kinds([`${at}^{}`])).get(`${at}^{}`) : undefined;
    return head?.type === "commit" ? head.id : other;
  }

  /** What was put in git's index, its own or a work tree's, that no commit has: it may be in no file any more. */
  async #staged(...commits: string[]): Promise<string[]> {
    const own = await this.#stagedIn("", commits);
    const [head = ""] = commits;
    for (const kept of await this.#kept())
      own.push(...(await this.#stagedIn(kept, [await this.#headOf(kept, head)])));
    return [...new Set(own)];
  }

  /** What is in the index git keeps there that none of these commits has: each a path and its content's id. */
  async #stagedIn(kept: string, commits: string[]): Promise<string[]> {
    const index = join(this.#aside.dir, "staged.index");
    const from = join(this.#gitDir, kept, "index");
    if (!(await there(from))) return [];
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
    const [{ ids, ...counts }, { files, repos, staged, shut }, { begun, marks: state }] =
      await together(this.commits(), this.files(), this.#unfinished());
    this.#checkPassedOver(shut);
    const { worktree } = this.#copy;
    const all = [...new Set([...files, ...staged.map((one) => one.split("\0")[0] ?? "")])];
    const made = await treesOf(worktree);
    const trees = placesOf(made);
    const others = repos.filter((one) => !trees.includes(one)); // each is told of once
    const what = words({ ...NONE, ...counts, files: all, repos: others, shut, begun, trees });
    if (!what) return null;
    const within = repos.map((one) => filesBelow(worktree, one, (path) => !isPackages(path)));
    const loose = [...files, ...shut, ...(await Promise.all(within)).flat()];
    const marks = await marksOf(worktree, loose);
    // Not where they are now: that is another place once the copy has another name.
    const kept = made.map(({ kept, said }) => [kept, said]);
    return { what, print: printOf({ ids, staged, marks, state, kept }) };
  }
}

const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const MOST_NAMED = 3;

const oneEach = (paths: string[]) => [...new Set(paths)].toSorted();

/** "a.ts, b.ts, c.ts and 1 more", each path cut to `most` characters */
function named(paths: string[], most = 80): string {
  const more = paths.length - MOST_NAMED;
  const first = paths.slice(0, MOST_NAMED).map((path) => plain(path, most));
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
  /** Where the work trees made from it are. */
  trees: string[];
}
const NONE: Counted = {
  ...{ commits: 0, stashes: 0, tags: 0 },
  ...{ files: [], repos: [], shut: [], begun: [], trees: [] },
};

/** Where those are that are still there. */
const placesOf = (trees: Tree[]) => trees.flatMap(({ at }) => (at === null ? [] : [at]));

/** What it holds is only told by the folder itself, so a yes to deleting it is one to anything in it. */
const shutWords = (shut: string[]) =>
  `${count(shut.length, "folder")} iStack can't open (${named(shut)}; ` +
  `deleting ${shut.length === 1 ? "it" : "them"} also deletes what is put in there later)`;

const treeWords = (trees: string[]) =>
  `${count(trees.length, "work tree")} that ${trees.length === 1 ? "stops" : "stop"} working without it ` +
  `(${named(trees, 300)})`;

/** What is said of a copy that is itself one of those. */
const ONLY_SHUT = "deleting it also deletes what is put in there later";

/** "2 commits, 1 stash and 4 changed or new files (a.ts, b.ts, c.ts and 1 more)"; "" for nothing. */
function words({ commits, stashes, tags, files, repos, shut, begun, trees }: Counted): string {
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
    ...(trees.length ? [treeWords(trees)] : []),
  ];
  const last = parts.pop() ?? "";
  return parts.length ? `${parts.join(", ")} and ${last}` : last;
}

/** All that is in the git folder of a clone before its first file is checked out; git locks one with `.lock`. */
const HALF_CLONE =
  /^(?:(?:HEAD|config|description|packed-refs|(?:hooks|info|logs|refs)\/.+)(?:\.lock)?|index\.lock|objects\/(?:info|pack)\/.+)$/;
const OBJECTS_LIMIT = 1024 * 1024 * 1024;

/**
 * Whether a copy that can't be read is one git was still making when its engine was killed: no file is in
 * it yet, and its git folder has nothing that a clone doesn't begin with, such as someone's commit. Its
 * objects are all the mirror's then, and in packs: one by itself was added by hand.
 */
async function isHalfMade(copy: string, aside: Aside): Promise<boolean> {
  if ((await shutBelow(copy, () => true, true)).length) return false;
  const all = await readdir(copy);
  if (!all.length) return true;
  const gitDir = join(copy, ".git");
  if (all.some((name) => name !== ".git") || !(await lstat(gitDir)).isDirectory()) return false;
  const files = await filesBelow(gitDir, ".", () => true);
  if (!files.every((one) => HALF_CLONE.test(one))) return false;
  const whole = files.filter((one) => !one.endsWith(".lock"));
  if ((await notGits(gitDir, whole)).length) return false;
  const packs = files.flatMap((one) => /^(.*)\.pack$/.exec(one)?.[1] ?? []);
  const known = packs.map((one) => isMirrors(aside, join(gitDir, `${one}.idx`)));
  return (await Promise.all(known)).every(Boolean);
}

/** Whether the mirror has all that a pack holds, by its index. */
async function isMirrors(aside: Aside, index: string): Promise<boolean> {
  const list = await readUntrusted(index, OBJECTS_LIMIT).catch(() => null);
  if (!list) return false;
  // "<offset> <id> (<crc>)"
  const ids = (await aside.fed(["show-index"], list)).map((line) => line.split(" ")[1] ?? "");
  const said = await aside.fed(["cat-file", "--batch-check=%(objectname)"], ids, aside.mirror);
  return said.length === ids.length && !said.some((line) => line.endsWith(" missing"));
}

/** What is at `path`, null only when nothing is: throws when that can't be told. */
const isThere = (path: string) =>
  lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

/** Whether anything of a run's is at `path`: a link there is removed as one, and what it names stays. */
async function isCopy(path: string): Promise<boolean> {
  const it = await isThere(path);
  return it !== null && !it.isSymbolicLink();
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

/** What of that such a print can't tell, in words for the user; null when it tells all. */
export async function unseenIn(copy: string): Promise<string | null> {
  const shut = await shutBelow(copy, (path) => !isPackages(path));
  return shut.length ? shutWords(oneEach(shut)) : null;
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
      return unlisted(check, one, error);
    }
  });
}

/** The same of a copy that can't be read, for this reason: all of it, but nothing for one that isn't there or whole yet. */
async function unlisted(
  { attempt, begun }: CopyCheck,
  aside: Aside,
  { message }: Odd,
): Promise<Held | null> {
  const { worktree } = attempt;
  // Another engine may have deleted it meanwhile (remove).
  if (!(await isCopy(worktree))) return null;
  if (begun === false && (await isHalfMade(worktree, aside))) return null;
  // What a yes to all of it covers beyond what it is now, and what else it would break.
  const shut = await shutBelow(worktree, (path) => !isPackages(path));
  // When those can't be listed, the folder they are in is one of the shut ones.
  const trees = placesOf(await treesOf(worktree).catch(() => []));
  const more = shut.includes(".") ? ONLY_SHUT : words({ ...NONE, shut: oneEach(shut), trees });
  return {
    what: `work iStack can't list, because ${message}${more && `, and ${more}`}`,
    print: await printOfAll(worktree),
  };
}

/** What the ticket's tries saved in the mirror (saveWork) that isn't on GitHub; throws as unsavedIn does. */
export async function unsavedInMirror(
  check: Omit<CopyCheck, "attempt" | "saved"> & { attempt: Pick<Attempt, "repo" | "number"> },
): Promise<Held | null> {
  return aside({ ...check, saved: false }, async (one) => {
    const saved = await one.saved();
    const ids = saved.length ? await one.missing(saved.map(({ id }) => id)) : [];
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
