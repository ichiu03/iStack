// Has parts of a ticket built side by side, each in a copy of its own, and joins them one at a time onto the lead's
// one line of commits. The lead runs a copy of this file (conductor/copies-tool.ts) in the run's sandbox:
//
//   node copies.ts make <name>=<file or folder>[,...] <name>=<file or folder>[,...]
//   node copies.ts run <name> <script> [<argument> ...]
//   node copies.ts remove <name> <file or folder>
//   node copies.ts diff <name>
//   node copies.ts join <name> --message "<commit message>" --check "<script> [<argument> ...]" [--check ...]
//   node copies.ts drop <name>
//
// A copy is files alone, with no git folder. All git here goes by the clone's, whose settings and hooks the
// sandbox lets nobody write, so nothing left in a copy is run or followed. A join is one commit that git moves the
// lead's branch on to, so a part is on it whole or not at all.
import { execFileSync, spawnSync } from "node:child_process";
import {
  constants,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";

process.removeAllListeners("warning"); // node says at each start that its SQLite is new

/** Few, as each helper runs tests: two runs may work on the user's Mac at once, and then six do there. */
const MOST = 3;
const ME = `node "${import.meta.filename}"`; // a home folder may have a space in its name
const USAGE = `Usage:
  ${ME} make <name>=<file or folder>,... <name>=<file or folder>,...
  ${ME} run <name> <script> [<argument> ...]
  ${ME} remove <name> <file or folder>
  ${ME} diff <name>
  ${ME} join <name> --message "<commit message>" --check "<script> [<argument> ...]"
  ${ME} drop <name>`;

/** The run's clone, where the copies are, and the scripts of package.json a run may start. */
const { clone, copies, scripts } = JSON.parse(
  readFileSync(join(import.meta.dirname, "places.json"), "utf8"),
) as { clone: string; copies: string; scripts: string[] };

/** What is wrong, in words for the lead. */
class No extends Error {}

/**
 * Files that many parts want, so the lead's alone: what says which packages there are, migrations, and what a
 * program writes.
 */
const SHARED = [
  /(^|\/)(package\.json|pnpm-[^/]*|\.npmrc|npm-shrinkwrap\.json|go\.(mod|sum)|[^/]*-lock\.(json|ya?ml)|[^/]*\.(lock|lockb|resolved))$/i,
  /(^|\/)(migrations?|drizzle|generated|__generated__)(\/|$)/i,
  /\.(gen|generated)\.[^/]+$/i,
];
const isShared = (path: string) => SHARED.some((one) => one.test(path));

/** A path as a disk that takes any case sees it, as a Mac's does. */
const folded = (path: string) => path.normalize("NFC").toLowerCase();
const isIn = (path: string, own: string) => `${folded(path)}/`.startsWith(`${folded(own)}/`);

interface Copy {
  /** The files and folders it may change. */
  own: string[];
  /** The commit it was made from. */
  base: string;
  /** What it was joined by. */
  checks?: string[];
  ended?: "joined" | "refused" | "dropped";
}

interface Known {
  copies: Record<string, Copy>;
  /** The join that git is moving the branch on to. */
  joining?: { name: string; commit: string };
}

const folderOf = (name: string) => join(copies, name);
/** Where a part is checked with all that is joined; no copy can have such a name. */
const JOINED = "all-joined";
const LIST = join(copies, "copies.json");

const known = (): Known =>
  existsSync(LIST) ? JSON.parse(readFileSync(LIST, "utf8")) : { copies: {} };

/** Whole or not at all: this may be stopped at any moment. */
function keep(now: Known): void {
  writeFileSync(`${LIST}.new`, JSON.stringify(now));
  renameSync(`${LIST}.new`, LIST);
}

const isOut = ({ ended }: Copy) => !ended;
const out = ({ copies: all }: Known) => Object.keys(all).filter((name) => isOut(all[name] as Copy));

/** What is at a path, itself if it is a link; undefined for nothing, and for one below a file. */
function infoOf(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
}

const away = (path: string) => rmSync(path, { recursive: true, force: true, maxRetries: 3 });

/** What is known of a copy that is still out. */
function outOf(name: string, now: Known): Copy {
  const copy = Object.hasOwn(now.copies, name) ? now.copies[name] : undefined;
  if (!copy) throw new No(`there is no copy called ${name}`);
  if (copy.ended) throw new No(`${name} was ${copy.ended}, so it isn't out any more`);
  return copy;
}

/** The same of one that is still the folder it was. */
function copyOf(name: string, now: Known): Copy {
  const copy = outOf(name, now);
  if (!infoOf(folderOf(name))?.isDirectory())
    throw new No(`${folderOf(name)} isn't a folder any more: drop ${name}`);
  return copy;
}

interface Where {
  /** The folder whose files it is about: the clone, or a copy. */
  dir?: string;
  /** The index to use in place of the clone's own. */
  index?: string;
  input?: string;
}

/** git, by the clone's own git folder whatever is in `dir`. */
const git = (args: string[], where?: Where) => gitBytes(args, where).toString();

function gitBytes(args: string[], { dir = clone, index, input = "" }: Where = {}): Buffer {
  const at = [`--git-dir=${join(clone, ".git")}`, `--work-tree=${dir}`];
  const safe = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "maintenance.auto=false"];
  const env = { ...process.env, ...(index && { GIT_INDEX_FILE: index }) };
  try {
    const all = [...at, ...safe.flatMap((one) => ["-c", one]), ...args];
    const how = { cwd: dir, env, input, maxBuffer: 1024 * 1024 * 1024 };
    return execFileSync("git", all, { ...how, stdio: "pipe" });
  } catch (error) {
    const { stderr = "", message } = error as Error & { stderr?: Buffer };
    throw new Error(`git ${args.join(" ").slice(0, 60)}: ${`${stderr}`.trim() || message}`);
  }
}

const names = (text: string) => text.split("\0").filter(Boolean);
const some = (paths: string[]) =>
  `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;

/** The folders of packages in the clone, or in a copy; with `more`, only those git lists. */
const packages = (where: Where = {}, ...more: string[]) =>
  names(git(["ls-files", "-z", "--others", "--directory", ...more], where))
    .filter((path) => /(^|\/)node_modules\/$/.test(path))
    .map((path) => path.slice(0, -1));

/**
 * What the lead's folder holds beyond its last commit, but for packages, and for new files with nothing in them: on
 * Linux, Claude Code's sandbox puts such a one in the clone for each file it guards there, while any command runs.
 */
const loose = () =>
  names(git(["status", "--porcelain", "-z", "--no-renames", "--untracked-files=all"])).flatMap(
    (said) => {
      const path = said.slice(3);
      const isNew = said.startsWith("??");
      if (isNew && /(^|\/)node_modules\//.test(path)) return [];
      return isNew && !infoOf(join(clone, path))?.size ? [] : [path];
    },
  );

/** The lead's last commit. Refused while its folder holds anything more: a join could lose that, or take it along. */
function head(): string {
  const more = loose();
  if (more.length)
    throw new No(
      `your own folder has changes that aren't committed: ${some(more)}. Nobody works there while copies are out: commit them, or put them back`,
    );
  return git(["rev-parse", "--verify", "HEAD^{commit}"]).trim();
}

/** One of each name, each with what it may change, as `make` was told. */
function wanted(words: string[]): [name: string, own: string[]][] {
  const all = words.map((word): [string, string[]] => {
    const [, name = "", paths = ""] = /^([a-z][a-z0-9]{0,20})=(.+)$/.exec(word) ?? [];
    if (!name) throw new No(`"${word}" isn't a name in small letters, =, and its files\n${USAGE}`);
    return [name, paths.split(",").map(cleaned)];
  });
  if (all.length < 2 || all.length > MOST || new Set(all.map(([name]) => name)).size < all.length)
    throw new No(
      `it takes 2 to ${MOST} names, all different: build a part alone in your own folder`,
    );
  return all;
}

/** A path in the repo as git has it. */
function inRepo(path: string): string {
  const own = path.replace(/^(\.\/)+|\/+$/g, "");
  if (/(^|\/)(\.{0,2}|\.git)(\/|$)/i.test(own))
    throw new No(`"${path}" isn't a file or folder in the repo, by its path there`);
  return own;
}

function cleaned(path: string): string {
  const own = inRepo(path);
  if (isShared(own))
    throw new No(
      `${own} is for all of them: change and commit it yourself first, and name it for none`,
    );
  return own;
}

/** Why these can't be built side by side, for what two of them would both change. */
function clash(all: [name: string, own: string[]][]): string | undefined {
  const each = all.flatMap(([name, own]) => own.map((path) => ({ name, path })));
  for (const a of each) {
    const b = each.find(({ name, path }) => name !== a.name && isIn(a.path, path));
    if (b) return `${a.name} and ${b.name} would both change ${a.path}`;
  }
  return undefined;
}

/** The files of a commit or a tree in a new folder, with the packages the clone has. */
function fill(name: string, from: string): void {
  const dir = folderOf(name);
  for (const old of [dir, `${dir}.index`]) away(old);
  mkdirSync(dir);
  git(["read-tree", "--reset", "-u", from], { dir, index: `${dir}.index` });
  // Real copies, which cost no room on a disk that can share blocks, as a Mac's: two test runs may write in them.
  const how = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE };
  const programs: string[] = [];
  const filter = (_: string, to: string) => {
    if (basename(dirname(to)) === ".bin") programs.push(to);
    return true; // with no filter, node passes `mode` over
  };
  for (const path of packages()) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(join(clone, path), join(dir, path), { ...how, filter });
  }
  for (const program of programs) moved(program, dir);
}

/** Has a program of the packages look in the folder it is in now: pnpm 9 and 10 write there where it was made. */
function moved(program: string, dir: string): void {
  if (!infoOf(program)?.isFile()) return;
  const inBytes = (path: string) => Buffer.from(path).toString("latin1"); // whatever it is written in stays so
  const text = readFileSync(program, "latin1");
  if (text.includes("\0") || !text.includes(inBytes(clone))) return;
  writeFileSync(program, text.replaceAll(inBytes(clone), inBytes(dir)), "latin1");
}

function make(words: string[]): string {
  const all = wanted(words);
  const why = clash(all);
  if (why)
    throw new No(`${why}, so they aren't apart. Build one after the other in your own folder`);
  if (!scripts.length)
    throw new No("nothing here can check a part before it is joined: build them one after another");
  const left = out(known());
  if (left.length) throw new No(`still out: ${left.join(", ")}. Join or drop them first`);
  const base = head();
  // Also what a make that was cut off left: until all of them are there, there is no list.
  const old = readdirSync(copies).filter((one) => !one.startsWith("lock.db"));
  for (const one of [basename(LIST), ...old]) away(join(copies, one));
  for (const [name] of all) fill(name, base);
  keep({ copies: Object.fromEntries(all.map(([name, own]) => [name, { own, base }])) });
  const each = all.map(
    ([name, own]) => `- ${name}: ${folderOf(name)}, to change only ${own.join(", ")}`,
  );
  return `Made from ${base.slice(0, 8)}, each with its packages:
${each.join("\n")}
Give each to one helper. Say in its kickoff: work in that folder alone, by whole paths; change only those files; run
checks with \`${ME} run <name> <script> [<file>]\` (${scripts.join(", ")}); no commit, and no git. To delete
a file: \`${ME} remove <name> <file>\`; to move one, write it anew and delete the old.
Nobody works in your own folder meanwhile. As each is done, one after another, read \`${ME} diff <name>\`, then
\`${ME} join <name> --message "<commit message>" --check "<script> <its tests>"\``;
}

/** Runs a script of the copy's package.json in it. */
function runIn(name: string, [script = "", ...more]: string[]): boolean {
  if (!scripts.includes(script))
    throw new No(`"${script}" isn't a script this run may start: ${scripts.join(", ")}`);
  const cwd = folderOf(name);
  const env = { ...process.env, pnpm_config_workspace_dir: cwd };
  // pnpm would find that these packages weren't installed here, and refuse or install.
  const args = ["--config.verify-deps-before-run=false", "run", script, ...more];
  return spawnSync("pnpm", args, { cwd, env, stdio: "inherit" }).status === 0;
}

interface Change {
  /** It wasn't there before. */
  isNew: boolean;
  /** Its mode and blob after it: a mode of zeros when it is gone. */
  mode: string;
  blob: string;
  path: string;
}

/** What differs between two commits or trees, a moved file as one that is gone and one that is new. */
function changes(from: string, to: string): Change[] {
  const fields = names(
    git(["diff-tree", "-r", "-z", "--raw", "--no-abbrev", "--no-renames", from, to]),
  );
  return fields.flatMap((said, i) => {
    if (i % 2) return [];
    const [, mode = "", , blob = ""] = said.split(" ");
    return [{ isNew: said.startsWith(":000000"), mode, blob, path: fields[i + 1] as string }];
  });
}

/** The files of a copy as a tree. Read anew: what is in the folder of the copies, a helper could have written. */
function treeOf(name: string, base: string): string {
  const where = { dir: folderOf(name), index: `${folderOf(name)}.index` };
  away(where.index);
  git(["read-tree", base], where);
  const but = packages(where, "--exclude-standard").map((path) => `:(exclude,literal)${path}`);
  // Letter by letter, or a Mac's git passes over a new name that differs from an old one in case alone.
  const how = ["-c", "core.ignorecase=false", "-c", "advice.addEmbeddedRepo=false"];
  git([...how, "add", "-A", "--", ".", ...but], where);
  return git(["write-tree"], where).trim();
}

/** What a copy holds that the repo ignores, but for packages: no part of what is joined. By the index of `treeOf`. */
const ignoredIn = (name: string) =>
  names(
    git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], {
      dir: folderOf(name),
      index: `${folderOf(name)}.index`,
    }),
  ).filter((path) => !/(^|\/)node_modules\//.test(path));

const PLAIN = /^(100644|100755|000000)$/;

/** Why a copy's changes can't go beside the others', in what was changed `since` by them or the lead. */
function notApart({ own }: Copy, made: Change[], since: Change[], tree: string) {
  const paths = (all: Change[]) => all.map(({ path }) => path);
  const taken = new Set(paths(since).map(folded));
  const all = Map.groupBy(names(git(["ls-tree", "-r", "-z", "--name-only", tree])), folded);
  const isTwice = ({ isNew, path }: Change) => isNew && (all.get(folded(path))?.length ?? 0) > 1;
  const why: [is: (one: Change) => boolean, string][] = [
    [
      ({ path }) => !own.some((one) => isIn(path, one)),
      `it changed files that aren't its own (${own.join(", ")})`,
    ],
    [({ path }) => isShared(path), "it changed files that are for you alone"],
    [({ mode }) => !PLAIN.test(mode), "it made a link or a repository"],
    [
      ({ path }) => made.some((one) => one.path.startsWith(`${path}/`)),
      "it has a folder where a file was, or a file where a folder was",
    ],
    [isTwice, "it has a name that differs from another in case alone"],
    [({ path }) => taken.has(folded(path)), "others changed the same files since"],
  ];
  const found = why.map(([is, said]) => ({ said, files: made.filter(is) }));
  const { said, files } = found.find((one) => one.files.length) ?? {};
  return files && `${said}: ${some(paths(files))}`;
}

/** The tree of `base` with those changes made. */
function madeOn(base: string, made: Change[]): string {
  const index = join(copies, ".whole.index");
  away(index);
  git(["read-tree", base], { index });
  const input = made.map(({ mode, blob, path }) => `${mode} ${blob}\t${path}\0`).join("");
  git(["update-index", "-z", "--index-info"], { index, input });
  return git(["write-tree"], { index }).trim();
}

/** Whether anything is written in a file of the clone. */
const isWritten = (path: string) => {
  const info = infoOf(join(clone, path));
  return info !== undefined && !info.isDirectory() && info.size > 0;
};

/** Of these files of the clone, those that aren't as `commit` has them. */
function unlike(commit: string, paths: string[]): string[] {
  const index = join(copies, ".whole.index");
  away(index);
  git(["read-tree", commit], { index });
  const its = new Set(names(git(["ls-files", "-z"], { index })));
  const other = new Set(names(git(["diff", "-z", "--name-only", "--no-ext-diff"], { index })));
  return paths.filter((path) => (its.has(path) ? other.has(path) : isWritten(path)));
}

/** Whether a file of the clone is only the beginning of what the part has there: git was cut off, as by a full disk. */
function isBegun(commit: string, path: string): boolean {
  const whole = gitBytes(["cat-file", "--filters", `${commit}:${path}`]);
  const now = readFileSync(join(clone, path));
  return now.length < whole.length && whole.subarray(0, now.length).equals(now);
}

/**
 * Puts what a join that was cut off may have written in the clone as the last commit has it. Refused while any of it is
 * neither so nor as the part has it: that is someone's work since.
 */
function putBack(name: string, commit: string): void {
  const all = changes(`${commit}^`, commit);
  const made = all.map(({ path }) => path);
  const gone = new Set(all.filter(({ mode }) => mode === "000000").map(({ path }) => path));
  const off = unlike("HEAD", made);
  const theirs = unlike(commit, off)
    .filter(isWritten)
    .filter((path) => gone.has(path) || !isBegun(commit, path));
  if (theirs.length)
    throw new No(
      `the join of ${name} was cut off, and these files were changed since: ${some(theirs)}. Commit those alone, then try again`,
    );
  // Git may have written its list of files too before it failed: left so, the next commit would have half the part.
  const listed = names(git(["diff-index", "--cached", "-z", "--name-only", "HEAD"]));
  const had = new Set(names(git(["ls-tree", "-r", "-z", "--name-only", "HEAD"])));
  const added = made.filter((path) => !had.has(path));
  for (const path of added) if (infoOf(join(clone, path))?.isFile()) rmSync(join(clone, path));
  onAll(
    ["update-index", "-z", "--force-remove", "--stdin"],
    added.filter((path) => listed.includes(path)),
  );
  const from = ["--source=HEAD", "--staged", "--worktree"];
  const them = [...from, "--pathspec-from-file=-", "--pathspec-file-nul"];
  const old = made.filter((path) => had.has(path) && (off.includes(path) || listed.includes(path)));
  onAll(["--literal-pathspecs", "restore", ...them], old);
}

/** Has git do that to these files of the clone, if there are any: it takes its lock for it. */
function onAll(args: string[], paths: string[]): void {
  if (paths.length) git(args, { input: paths.map((path) => `${path}\0`).join("") });
}

/** Ends a copy: what it holds is on the branch, or isn't wanted. It stays when some of it couldn't be joined. */
function end(now: Known, name: string, how: "joined" | "dropped"): void {
  (now.copies[name] as Copy).ended = how;
  delete now.joining;
  keep(now);
  if (how === "joined" && ignoredIn(name).length) return;
  try {
    away(folderOf(name));
  } catch {
    // Something of its helper's still writes there: it goes with the next ones, or with the run.
  }
}

const isOnBranch = (commit: string) => {
  try {
    git(["merge-base", "--is-ancestor", commit, "HEAD"]);
    return true;
  } catch {
    return false;
  }
};

/** What was cut off in the middle of its join is on the branch whole, or none of it stays in the clone. */
function settled(now: Known): Known {
  if (!now.joining) return now;
  const { name, commit } = now.joining;
  rmSync(join(clone, ".git", "index.lock"), { force: true }); // of the git that was cut off with it
  if (isOnBranch(commit)) end(now, name, "joined");
  else {
    putBack(name, commit);
    delete now.joining;
    keep(now);
  }
  return now;
}

/** Moves the lead's branch, and its files, on to `commit`: all of it or nothing. */
function land(now: Known, name: string, commit: string): void {
  // A stop is waited for: this takes less than the time a run gets to end.
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, () => {});
  keep({ ...now, joining: { name, commit } });
  try {
    git(["merge", "--ff-only", "--quiet", "--no-overwrite-ignore", commit]);
  } catch (error) {
    putBack(name, commit);
    keep(now);
    throw error;
  }
  end(now, name, "joined");
}

/** What a shell would read as more than one command, or as words that aren't split at each space. */
const SHELL = /[;&|<>`"'\\\n]|\$\(/;

/** The checks of a part, each a script and its arguments. */
function wantedChecks(checks: string[]): string[] {
  if (!checks.length) throw new No(`it needs a check\n${USAGE}`);
  const odd = checks.find((one) => SHELL.test(one));
  if (odd)
    throw new No(
      `"${odd}" isn't one script with plain arguments. No shell reads it: give each check by a --check of its own`,
    );
  return checks.map((one) => one.trim());
}

/**
 * Has checks run on the lead's commit with this part in it, in a folder made of just that and the clone's packages: what
 * only the part's own copy has can't help them.
 */
function check(
  tree: string,
  { own, before, ignored }: Record<"own" | "before" | "ignored", string[]>,
) {
  fill(JOINED, tree);
  const failed = [...new Set([...own, ...before])].find((one) => !runIn(JOINED, one.split(/\s+/)));
  if (failed) {
    const without = ignored.length
      ? `, and without what the repo ignores of it (${some(ignored)})`
      : "";
    const whose = own.includes(failed)
      ? ""
      : " That is a check of a part joined before: if you changed that part since, so that it can't pass any more, drop this one and build it in your own folder.";
    throw new No(
      `\`${failed}\` fails with it on top of what is joined${without}. Have it put right in its copy, then join it again.${whose} That code stays in ${folderOf(JOINED)}, to read, and your own folder is as it was`,
    );
  }
  away(folderOf(JOINED));
}

/** What the lead does after a part went. */
function next(now: Known): string {
  const left = out(now);
  return left.length
    ? `Still out: ${left.join(", ")}.`
    : "None is out any more: run the checks for the whole, as for any change.";
}

/** Deletes a file or folder of a copy, by its path there or its whole one: a run may start neither `rm` nor `mv`. */
function remove(name: string, [path = ""]: string[]): string {
  copyOf(name, known());
  const dir = folderOf(name);
  const own = inRepo(path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : path);
  rmSync(join(dir, own), { recursive: true });
  return `Deleted ${own}.`;
}

function diff(name: string): string {
  const { base } = copyOf(name, known());
  const args = ["diff", "--no-ext-diff", "--no-textconv", base, treeOf(name, base)];
  return git(args) || "Nothing has changed in it.";
}

function joinPart(name: string, message: string, checks: string[]): string {
  const now = settled(known());
  const copy = copyOf(name, now);
  if (!message.trim()) throw new No(`it needs a message\n${USAGE}`);
  copy.checks = wantedChecks(checks);
  const base = head();
  const its = treeOf(name, copy.base);
  const made = changes(copy.base, its);
  if (!made.length) throw new No("nothing in its copy has changed");
  const why = notApart(copy, made, changes(copy.base, base), its);
  if (why) {
    copy.ended = "refused";
    keep(now);
    throw new No(
      `${why}. It can't be joined any more: once no copy is out, have it done again in your own folder, on top of the rest. What it made stays in ${folderOf(name)}, to read`,
    );
  }
  const there = made.filter(({ isNew, path }) => isNew && existsSync(join(clone, path)));
  if (there.length)
    throw new No(
      `${some(there.map(({ path }) => path))} is in your own folder too, in no commit. Give it another name in the copy, or drop ${name} and build it in your own folder`,
    );
  const ignored = ignoredIn(name);
  const tree = madeOn(base, made);
  // Its own first, then those of the parts it is put on top of: it may have broken one.
  const joined = Object.values(now.copies).filter(({ ended }) => ended === "joined");
  const before = joined.flatMap((one) => one.checks ?? []);
  check(tree, { own: copy.checks, before, ignored });
  if (head() !== base) throw new No("your branch moved on while its checks ran: join it again");
  const commit = git(["commit-tree", tree, "-p", base], { input: message }).trim();
  land(now, name, commit);
  const kept = ignored.length
    ? ` Not joined, as the repo ignores it: ${some(ignored)}. That stays in ${folderOf(name)}, to read.`
    : "";
  return `Joined ${name} as ${commit.slice(0, 8)}: ${some(made.map(({ path }) => path))}.${kept} ${next(now)}`;
}

function drop(name: string): string {
  const now = settled(known());
  outOf(name, now);
  end(now, name, "dropped");
  return `Dropped ${name}, with all that was in its copy. ${next(now)}`;
}

/** Does it while no other command does any of this. The system lets go of the lock however this ends. */
function alone(work: () => string): string {
  mkdirSync(copies, { recursive: true });
  const lock = new DatabaseSync(join(copies, "lock.db"));
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch {
    throw new No("another copy is being made or joined: wait for that, then try again");
  }
  try {
    return work();
  } finally {
    lock.close();
  }
}

/** Runs a check for a helper, whose own command this then is. */
function run(name: string, words: string[]): string {
  copyOf(name, known());
  if (!runIn(name, words)) process.exitCode = 1;
  return "";
}

function joinAs(name: string, args: string[]): string {
  const text = { type: "string" } as const;
  const options = { message: text, check: { ...text, multiple: true } } as const;
  const { message = "", check: checks = [] } = parseArgs({ args, options }).values;
  return joinPart(name, message, checks);
}

const COMMANDS: Record<string, (name: string, rest: string[]) => string> = {
  make: (first, rest) => alone(() => make([first, ...rest])),
  run,
  remove,
  diff: (name) => alone(() => diff(name)),
  join: (name, rest) => alone(() => joinAs(name, rest)),
  drop: (name) => alone(() => drop(name)),
};

function told([what = "", name = "", ...rest]: string[]): string {
  const command = Object.hasOwn(COMMANDS, what) ? COMMANDS[what] : undefined;
  if (!command || !name) throw new No(USAGE);
  return command(name, rest);
}

try {
  const said = told(process.argv.slice(2));
  if (said) console.log(said);
} catch (error) {
  console.error(
    `${error instanceof No ? "Refused" : "Failed, and nothing was joined"}: ${(error as Error).message}.`,
  );
  process.exitCode = 1;
}
