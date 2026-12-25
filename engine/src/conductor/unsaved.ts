// What a run's copy holds that is nowhere else: commits, on a branch or only in git's history of what was
// checked out, stashes, what a rebase, merge or cherry-pick that isn't finished set aside, changed and new
// files, ones the repo ignores but nothing makes again, folders nobody can look into, tags, repositories
// inside it, and work trees made from it. Asked before a copy is deleted, so nothing goes that only it had:
// it holds nothing only when all of it was read and is known to be harmless, and what can't be told, for an
// error too, counts as something. An agent wrote the copy, so it is read as harvest and saveWork (isolation.ts)
// read one: git never runs in it or with its config, only from a throwaway repo, after its git folder is
// checked. See docs/architecture.md, "Cleaning up".
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, lstat, mkdir, readdir, realpath, rename } from "node:fs/promises";
import { basename, join } from "node:path";
import type { Attempt } from "../api.ts";
import { plain } from "../review/plain.ts";
import { NEWEST_TAG } from "./clash-run.ts";
import { madeAgain } from "./commit-words.ts";
import { type Loose, looseIn, names, together } from "./copy-files.ts";
import { asideOf, type Place, remove, removeIf } from "./delete.ts";
import { filesBelow, type Mark, marksOf, printOf, shutBelow } from "./fingerprint.ts";
import {
  checkFolder,
  inside,
  isTree,
  notGits,
  Odd,
  type Tree,
  there,
  treesOf,
} from "./git-folder.ts";
import {
  besideMirror,
  fetchFrom,
  fetchGithub,
  git,
  gitBytes,
  githubTags,
  hardened,
  type IsolationPlaces,
  leftByMerge,
  mirrorOf,
  readOutboxFile,
  readUntrusted,
  SAFE,
  savedRef,
} from "./isolation.ts";
import { sayable } from "./left-out.ts";
import { inPackages, isPackages, Tracked } from "./packages.ts";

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

const lines = (text: string) => text.split("\n").filter(Boolean);
const HISTORY_LIMIT = 16 * 1024 * 1024;

/** A commit's id, but not the one that stands for none. */
const ID = /^(?!0+$)[0-9a-f]{40,64}$/;
/** How each line begins of the files git keeps those in; a work tree's HEAD may be on a branch. */
const NAMES_ONE = /^(?:[0-9a-f]{40,64}(?:[ \t]|$)|ref: )/;

/** The lines of one of git's logs of a ref (`<old> <new> …`), of a file that is one ref, or of FETCH_HEAD. */
async function linesOf(log: string): Promise<string[]> {
  const text = await readOutboxFile(log, HISTORY_LIMIT).catch(() => {
    throw new Odd("its history can't be read");
  });
  const all = lines(text ?? "");
  if (!all.every((line) => NAMES_ONE.test(line))) throw new Odd("its history was changed");
  return all;
}

/** The commits those lines name. */
const commitsIn = (all: string[]) =>
  all.flatMap((line) => line.split(/[ \t]/, 2)).filter((one) => ID.test(one));

/** A log's line of a commit that was amended: what it was, and what it became. */
const AMENDED = /^(\S+) (\S+) .*\tcommit \(amend\)/;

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
  ...["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"],
  ...["rebase-merge/orig-head", "rebase-apply/orig-head"],
];
/** Where git keeps what a branch was at before a rebase or a reset: a log too, of one line. */
const WAS_AT = ["ORIG_HEAD"];
/** Where a work tree made from the copy is, on no branch maybe, and refs only it has: a fetch brings neither. */
const OF_ONE_TREE = ["HEAD", "refs"];

/** What the copy's own git has. */
interface Own {
  /** The commits that a ref names, or something git hasn't finished. */
  tips: string[];
  /** Those a log names: most are there too. */
  logged: string[];
  /** What was amended, by what it became. */
  amends: [was: string, now: string][];
  stashes: string[];
  /** Tags that are more than a commit's name. */
  tags: string[];
}

/** What git says when it passes over something it can't read, and goes on as if that weren't there. */
const COMPLAINT = /^(?:warning|error|fatal): /;
/** The path it says that of, up to its end or to where git cuts what it says. */
const PASSED_OVER = /'(.*)'|'(.*)$/;

/** What it says that of when it can't read what the repo ignores (a link, say): then it only lists more. */
const RULES = /(?:^|\/)\.git(?:ignore|attributes)$/;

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

  /** As git, with `input`; where that finds nothing, it says so by its end (check-ignore). */
  readonly ask = async (
    args: string[],
    more: NodeJS.ProcessEnv,
    input?: string,
  ): Promise<string> => {
    if (input === undefined) return this.git(args, more, []);
    const all = [...SAFE, ...args];
    const said = gitBytes(all, { ...this.env, ...more }, this.ms, input, undefined, this.heard);
    const none = (error: Error & { code?: number }) =>
      error.code === 1 ? "" : this.#failed(error);
    return (await said.catch(none)).toString("utf8");
  };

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

  /** The refs of the ticket's saved work in the mirror, and of its small pull requests, asked once a look. */
  saved(): Promise<Ref[]> {
    this.#saved ??= (async () => {
      if (!(await isThere(join(this.mirror, "HEAD")))) return [];
      const { number } = this.check.attempt;
      const its = ["saved", "pieces"].map((of) => `refs/istack/${of}/${number}-*`);
      return this.#refsOf(this.mirror, ...its);
    })();
    return this.#saved;
  }

  /** What GitHub has, and the ticket's saved work if that stays: the last commits of it. */
  async known(): Promise<string[]> {
    const github = (await this.refs()).filter(({ name }) => name.startsWith("refs/github/"));
    return [...github, ...(this.check.saved ? await this.saved() : [])].map(({ id }) => id);
  }

  /**
   * Every commit of these that GitHub doesn't have, nor, if that stays, the ticket's saved work. One GitHub
   * has with a mention taken out of its message, or out of an earlier one's, is there (withoutMentions).
   */
  readonly missing = async (tips: string[]): Promise<string[]> => {
    const but = (await this.known()).map((one) => `^${one}`);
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
  };
}

/** Whether a commit's files were just so in one it goes on from: it takes back what came between. */
async function takesBack(aside: Aside, [id, tree]: readonly [string, string]): Promise<boolean> {
  const show = ["rev-list", "--no-commit-header", "--format=%T", "--stdin"];
  const [, ...before] = await aside.fed(show, [id]);
  return before.includes(tree);
}

/** Whether a commit that was amended lost a file by that: the file may be in no other. */
async function lostFile(aside: Aside, [was, now]: readonly [string, string]): Promise<boolean> {
  const gone = ["diff-tree", "-r", "--diff-filter=D", "--name-only", was, now];
  return (await aside.git(gone)) !== "";
}

/** Those for which `is` says no. */
async function without<T>(all: T[], is: (one: T) => Promise<boolean>): Promise<T[]> {
  const said = await Promise.all(all.map(is));
  return all.filter((_, i) => !said[i]);
}

/**
 * Of the `lost` commits that only a log names (`steps`), those whose work went on to what is known
 * (Aside.known): the commit, one that goes on from it, or one it was amended to is there, or has the very
 * same files as one there. But not when it has the files of one it goes on from too (takesBack): that is work
 * undone, whatever else has those files. Nor by an amend that took a file out (lostFile). With these go
 * only their messages, and what was changed again on the way.
 */
async function wentOn(
  aside: Aside,
  steps: string[],
  lost: Set<string>,
  own: Own,
): Promise<Set<string>> {
  const show = ["rev-list", "--no-commit-header", "--stdin"];
  const said = await aside.fed([...show, "--no-walk", "--format=%H %T %P"], steps);
  const all = said.map((line) => line.split(" ")) as [
    id: string,
    tree: string,
    ...from: string[],
  ][];
  const others = [...(await aside.known()), ...steps.map((one) => `^${one}`)];
  const trees = new Set(await aside.fed([...show, "--format=%T"], others));
  const isKept = (id: string) => own.logged.includes(id) && !lost.has(id);
  const from = new Map(all.map(([id, , ...parents]) => [id, parents]));
  const amends = await without(
    own.amends.filter(([was, now]) => from.has(was) && (from.has(now) || isKept(now))),
    (one) => lostFile(aside, one),
  );
  const same = all.flatMap(([id, tree]) => (trees.has(tree) ? [[id, tree] as const] : []));
  const ends = [
    ...(await without(same, (one) => takesBack(aside, one))).map(([id]) => id),
    ...amends.flatMap(([was, now]) => (isKept(now) ? [was] : [])),
  ];
  const found = new Set<string>();
  for (let one = ends.pop(); one !== undefined; one = ends.pop()) {
    const parents = from.get(one);
    if (!parents || found.has(one)) continue;
    found.add(one);
    ends.push(...parents, ...amends.flatMap(([was, now]) => (now === one ? [was] : [])));
  }
  return found;
}

/** What a work tree made from the copy holds, and whether that is nothing at all. */
interface TreeLook extends Omit<Loose, "tracked"> {
  staged: string[];
  isSpent: boolean;
}

/** A merge iStack began in a copy, for its agent to settle what clashes (clash-run.ts). */
interface Settling {
  into: string;
  tree: string;
  clashing: string[];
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

  /** The lines of these files of git's, which name commits. */
  async #lines(paths: string[]): Promise<string[]> {
    const all = [];
    for (const path of paths) all.push(...(await linesOf(join(this.#gitDir, path))));
    return all;
  }

  /** What was begun in it and isn't finished, in words, and what git keeps of that; but for these of its own. */
  async #unfinished(but: string[]): Promise<{ begun: string[]; marks: Mark[] }> {
    const kinds = Object.entries(UNFINISHED);
    const found = await Promise.all(
      kinds.map(async ([name, what]) => ({
        what,
        files: await this.#found((await this.#each([name])).filter((one) => !but.includes(one))),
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
    const were = await this.#lines([
      ...logs.filter((log) => !isStash(log)),
      ...(await this.#each(WAS_AT)),
    ]);
    const of = (await this.#kept()).flatMap((one) => OF_ONE_TREE.map((name) => join(one, name)));
    const more = [...(await this.#each(CAME_FROM)), ...(await this.#found(of))];
    const named = commitsIn(await this.#lines(more));
    tips.push(...named);
    const logged = commitsIn(were);
    const aside = [...logs.filter(isStash), ...(await this.#each(SET_ASIDE))];
    stashes.push(...commitsIn(await this.#lines(aside)));
    const peeled = (id: string) => `${id}^{}`;
    const ids = [...named, ...logged];
    const kinds = await this.#kinds([...ids, ...[...tips, ...logged, ...stashes].map(peeled)]);
    // A tag or a file that was fetched by its name is in FETCH_HEAD only.
    tags.push(...ids.filter((id) => (kinds.get(id)?.type ?? "commit") !== "commit"));
    const commits = (all: string[]) => {
      const real = all.flatMap((one) => kinds.get(peeled(one)) ?? []);
      return [...new Set(real.filter(({ type }) => type === "commit").map(({ id }) => id))];
    };
    const amends = were.flatMap((line) => {
      const [, was, now] = AMENDED.exec(line) ?? [];
      return was && now ? [[was, now] as [string, string]] : [];
    });
    return {
      ...{ tips: commits(tips), logged: commits(logged), stashes: commits(stashes) },
      ...{ amends, tags },
    };
  }

  /** The commits, stashes and tags that are nowhere else, and the names of all of them. */
  async commits(): Promise<Record<"commits" | "stashes" | "tags", number> & { ids: string[] }> {
    const own = await this.#own();
    const { tips, logged, stashes, tags } = own;
    const { missing } = this.#aside;
    const lost = new Set(await missing([...tips, ...logged, ...stashes]));
    if (logged.some((one) => lost.has(one))) {
      const named = new Set(await missing([...tips, ...stashes]));
      const steps = [...lost].filter((one) => !named.has(one));
      for (const one of await wentOn(this.#aside, steps, lost, own)) lost.delete(one);
    }
    const commits = stashes.length ? await missing([...tips, ...logged]) : [...lost];
    const isLost = commits.filter((one) => lost.has(one));
    const only = stashes.filter((one) => lost.has(one) && !isLost.includes(one));
    const named = await this.#aside.missingTags(tags);
    const all = [...[...lost].toSorted(), ...named];
    return { commits: isLost.length, stashes: only.length, tags: named.length, ids: all };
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
   * What is in its files and in git's index that no commit has, and what of that is a repository or can't be
   * looked into; also in each work tree in it, and which of the work trees made from it to ask about. The
   * merge that iStack began in it `isSettled` when the saved work has it, or nobody went on with it.
   */
  async files(): Promise<
    Record<"files" | "repos" | "staged" | "shut", string[]> & { trees: Tree[]; isSettled: boolean }
  > {
    const { worktree } = this.#copy;
    const { base: at, head } = await this.#base();
    const settling = await this.#settling(head);
    const base = settling && at === head ? settling.tree : at;
    const made = await treesOf(worktree);
    const real = (await together(...made.map((tree) => this.#isReal(tree)))).flat();
    const [own, modules, staged] = await together(
      this.#looseIn("", base, real),
      this.#keptModules(),
      this.#stagedIn("", [head, base, ...(settling ? [settling.tree] : [])], settling?.clashing),
    );
    const all: Omit<TreeLook, "isSpent">[] = [
      { ...own, staged, repos: [...own.repos, ...modules] },
    ];
    const trees: Tree[] = [];
    for (const tree of made) {
      const its = await this.#ofTree(tree, head, real);
      all.push(its);
      if (tree.at !== null && !its.isSpent) trees.push(tree);
    }
    const repos = oneEach(all.flatMap((one) => one.repos)).filter((one, _, those) =>
      those.every((other) => !one.startsWith(`${other}/`)),
    );
    const isSettled =
      settling !== null && (at === head ? !own.files.length : await this.#hasMerge(at, settling));
    return {
      ...{ trees, repos, files: all.flatMap((one) => one.files) },
      isSettled,
      staged: all.flatMap((one) => one.staged),
      shut: oneEach(all.flatMap((one) => one.shut)),
    };
  }

  /**
   * What a work tree made from it holds, by the paths in the copy of one that is in it. One is spent when it
   * is in it, all of it was read, nothing is in it, and its last commit is kept: it goes unasked. `real` are
   * the places of those in it, and `head` is what to compare with when it doesn't say what it is on.
   */
  async #ofTree({ at, inside, kept }: Tree, head: string, real: string[]): Promise<TreeLook> {
    const under = inside && at ? join(at, "/") : "";
    const on = await this.#headOf(kept);
    const staged = (await this.#stagedIn(kept, [on ?? head])).map((one) => `${under}${one}`);
    if (!on || at === null || !real.includes(at))
      return { files: [], repos: [], shut: [], staged, isSpent: false };
    const { files, repos, shut } = await this.#looseIn(under, on, real);
    const begun = await this.#found(Object.keys(UNFINISHED).map((one) => join(kept, one)));
    const left = [staged, files, repos, shut, begun, await this.#aside.missing([on])];
    return { files, repos, shut, staged, isSpent: !left.flat().length };
  }

  /**
   * The merge iStack began in it, while that isn't finished: the commit it brings in, the tree of the
   * files it left, and git's lines of what clashes.
   */
  async #settling(head: string): Promise<Settling | null> {
    const [into] = await this.#lines(["MERGE_HEAD"]);
    const newest = `refs/copy/refs/tags/${NEWEST_TAG}`;
    const its = (await this.#aside.refs()).find(({ name }) => name === newest);
    if (!into || its?.id !== into) return null;
    const { dir, env } = this.#aside;
    return { into, ...(await leftByMerge(dir, head, into, env)) };
  }

  /** Whether the saved work goes on from that merge. */
  async #hasMerge(saved: string, { into }: Settling): Promise<boolean> {
    return lines(await this.#aside.git(["rev-parse", `${saved}^@`])).includes(into);
  }

  /** The place of a work tree that is really in the copy: a folder there, through no link, that is that tree's. */
  async #isReal({ at, inside, kept }: Tree): Promise<string[]> {
    if (!inside || at === null) return [];
    const copy = await realpath(this.#copy.worktree);
    const path = join(copy, at);
    const isIt = (await isTree(path, basename(kept))) && (await realpath(path)) === path;
    return isIt ? [at] : [];
  }

  /** What is in the folder at `under` in the copy ("" or a work tree's, with `/`), by its paths in the copy. */
  async #looseIn(under: string, base: string, trees: string[]): Promise<Loose> {
    const dir = join(this.#copy.worktree, under);
    const within = trees.flatMap((one) => (one.startsWith(under) ? [one.slice(under.length)] : []));
    const loose = await looseIn({ dir, base, trees: within }, this.#aside.ask, this.#aside.dir);
    this.#checkPassedOver(loose);
    const from = (paths: string[]) => paths.map((path) => `${under}${path}`);
    const { files, repos, shut } = loose;
    return { ...loose, files: from(files), repos: from(repos), shut: from(shut) };
  }

  /** Refuses the copy when git passed over anything there but what is `shut`, and so asked about, or packages. */
  #checkPassedOver({ shut, tracked }: Loose): void {
    const isTold = (line: string) => {
      const [, path, cut] = PASSED_OVER.exec(line) ?? [];
      const at = path ?? cut;
      if (at === undefined) return false;
      if (RULES.test(at)) return true;
      const isIn = (one: string) =>
        `${at}/`.startsWith(`${one}/`) || (cut !== undefined && one.startsWith(cut));
      return inPackages(`${at}/`, tracked) || shut.some(isIn);
    };
    // Each is of a path in the folder that was looked at last.
    if (!this.#aside.complaints.splice(0).every(isTold)) throw new Odd("git can't read all of it");
  }

  /** The repositories git keeps of submodules, also of one whose folder was taken out: with its commits. */
  async #keptModules(): Promise<string[]> {
    const found = (await this.#each(["modules"])).map(async (path) => {
      const names = await inside(join(this.#gitDir, path));
      return names.map((name) => join(".git", path, name));
    });
    return (await Promise.all(found)).flat();
  }

  /** The commit that a work tree made from it is on; none for one on a branch that is gone. */
  async #headOf(kept: string): Promise<string | undefined> {
    const text = await readOutboxFile(join(this.#gitDir, kept, "HEAD"), 4096).catch(() => null);
    const at = text?.trim().replace(/^ref: /, "refs/copy/");
    const head = at ? (await this.#kinds([`${at}^{}`])).get(`${at}^{}`) : undefined;
    return head?.type === "commit" ? head.id : undefined;
  }

  /**
   * What is in the index git keeps there that none of these commits has: each a path and its content's id.
   * Left out: a file that clashes in a merge just as git's lines in `known` say, which a merge makes again.
   */
  async #stagedIn(kept: string, commits: string[], known: string[] = []): Promise<string[]> {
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
    const own = first.filter((one) => more.every((other) => other.includes(one)));
    const same = own.length && known.length ? await this.#asMerged(index, known) : [];
    return own.filter((one) => !same.includes(one.split("\0")[0] ?? ""));
  }

  /** The paths an index still has just as a merge left them there, by git's lines of what clashes in it. */
  async #asMerged(index: string, known: string[]): Promise<string[]> {
    const listed = ["ls-files", "--unmerged", "-z"];
    const now = names(await this.#aside.git(listed, { GIT_INDEX_FILE: index }));
    const pathOf = (one: string) => one.slice(one.indexOf("\t") + 1);
    const others = now.filter((one) => !known.includes(one)).map(pathOf);
    return now.map(pathOf).filter((path) => !others.includes(path));
  }

  /** All it holds that is nowhere else; null when that is nothing. */
  async holds(): Promise<Held | null> {
    const [{ ids, ...counts }, { files, repos, staged, shut, trees, isSettled }] = await together(
      this.commits(),
      this.files(),
    );
    const { begun, marks: state } = await this.#unfinished(isSettled ? ["MERGE_HEAD"] : []);
    this.#checkPassedOver({ files, repos, shut, tracked: new Tracked() });
    const { worktree } = this.#copy;
    const all = [...new Set([...files, ...staged.map((one) => one.split("\0")[0] ?? "")])];
    const what = words({ ...NONE, ...counts, files: all, repos, shut, begun, ...placesOf(trees) });
    if (!what) return null;
    const within = repos.map((one) => filesBelow(worktree, one, (path) => !isPackages(path)));
    const loose = [...files, ...shut, ...(await Promise.all(within)).flat()];
    const marks = await marksOf(worktree, loose);
    // Not where they are now: that is another place once the copy has another name.
    const kept = trees.map(({ kept, said }) => [kept, said]);
    return { what, print: printOf({ ids, staged, marks, state, kept }) };
  }
}

const count = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
const MOST_NAMED = 3;
/** For a path that holds what looks like a secret itself (sayable): that is never written down. */
const UNSAYABLE = "one named like a password or a key";

const oneEach = (paths: string[]) => [...new Set(paths)].toSorted();

/** "a.ts, b.ts, c.ts and 1 more", each path cut to `most` characters */
function named(paths: string[], most = 80): string {
  const more = paths.length - MOST_NAMED;
  const first = paths
    .slice(0, MOST_NAMED)
    .map((path) => (sayable(path) === null ? UNSAYABLE : plain(path, most)));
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
  /** Where the work trees made from it are: in it, and elsewhere. */
  inner: string[];
  outer: string[];
}
const NONE: Counted = {
  ...{ commits: 0, stashes: 0, tags: 0 },
  ...{ files: [], repos: [], shut: [], begun: [], inner: [], outer: [] },
};

/** Where those are that are still there. */
function placesOf(trees: Tree[]): Pick<Counted, "inner" | "outer"> {
  const of = (where: boolean) =>
    trees.flatMap(({ at, inside }) => (at === null || inside !== where ? [] : [at]));
  return { inner: of(true), outer: of(false) };
}

/** What it holds is only told by the folder itself, so a yes to deleting it is one to anything in it. */
const shutWords = (shut: string[]) =>
  `${count(shut.length, "folder")} iStack can't open (${named(shut)}; ` +
  `deleting ${shut.length === 1 ? "it" : "them"} also deletes what is put in there later)`;

const outerWords = (trees: string[]) =>
  `${count(trees.length, "work tree")} that ${trees.length === 1 ? "stops" : "stop"} working without it ` +
  `(${named(trees, 300)})`;
const innerWords = (trees: string[]) =>
  `${count(trees.length, "work tree")} inside it, which ${trees.length === 1 ? "is" : "are"} deleted with it ` +
  `(${named(trees, 300)})`;

/** What is said of a copy that is itself one of those. */
const ONLY_SHUT = "deleting it also deletes what is put in there later";

/** "2 commits, 1 stash and 4 changed or new files (a.ts, b.ts, c.ts and 1 more)"; "" for nothing. */
function words({ commits, stashes, tags, files, repos, shut, begun, ...trees }: Counted): string {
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
    ...(trees.inner.length ? [innerWords(trees.inner)] : []),
    ...(trees.outer.length ? [outerWords(trees.outer)] : []),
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
  const more = shut.includes(".") ? ONLY_SHUT : words({ ...NONE, shut: oneEach(shut), ...trees });
  return {
    what: `work iStack can't list, because ${message}${more && `, and ${more}`}`,
    print: await printOfAll(worktree),
  };
}

/** What the ticket's tries saved in the mirror (saveWork), or handed in as small pull requests, that isn't on GitHub; throws as unsavedIn does. */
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
 * it. `small`: the ticket's small pull requests, whose work GitHub has. Answers what it did with that one, for the run's log; null when there was none. With `again` it is
 * the run's own, of an engine that is gone, whose agent works on another machine: then it throws while
 * that can't be told, as it is tried again.
 */
export async function makeRoom(
  places: IsolationPlaces,
  run: Pick<Attempt, "repo" | "number" | "attempt" | "worktree" | "fix_pr"> & { small?: number[] },
  env: NodeJS.ProcessEnv,
  again = false,
): Promise<string | null> {
  const { worktree, fix_pr, small = [] } = run;
  if (!(await isCopy(worktree))) {
    await remove(worktree, { in: places.workDir });
    return null;
  }
  const check = { places, prs: [...(fix_pr ? [fix_pr] : []), ...small], env, saved: false };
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
