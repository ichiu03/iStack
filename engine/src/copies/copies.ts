// Has parts of a ticket built side by side, each in a copy of its own, and joins them one at a time onto the lead's
// one line of commits. The lead runs a copy of this file (conductor/copies-tool.ts) in the run's sandbox:
//
//   node copies.ts make <name>=<file or folder>[,...] <name>=<file or folder>[,...]
//   node copies.ts run <name> <script> [<argument> ...]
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
  /** The commit its files are compared with. */
  base: string;
  ended?: "joined" | "refused" | "dropped";
}

interface Known {
  copies: Record<string, Copy>;
  /** The join that git is moving the branch on to. */
  joining?: { name: string; commit: string };
}

const folderOf = (name: string) => join(copies, name);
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
  if (!lstatSync(folderOf(name), { throwIfNoEntry: false })?.isDirectory())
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
function git(args: string[], { dir = clone, index, input = "" }: Where = {}): string {
  const at = [`--git-dir=${join(clone, ".git")}`, `--work-tree=${dir}`];
  const safe = ["core.hooksPath=/dev/null", "core.fsmonitor=false", "maintenance.auto=false"];
  const env = { ...process.env, ...(index && { GIT_INDEX_FILE: index }) };
  try {
    const all = [...at, ...safe.flatMap((one) => ["-c", one]), ...args];
    const how = { cwd: dir, env, input, maxBuffer: 1024 * 1024 * 1024 };
    return execFileSync("git", all, { ...how, stdio: "pipe" }).toString();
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
      return isNew && !lstatSync(join(clone, path), { throwIfNoEntry: false })?.size ? [] : [path];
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

function cleaned(path: string): string {
  const own = path.replace(/^(\.\/)+|\/+$/g, "");
  if (/(^|\/)(\.{0,2}|\.git)(\/|$)/i.test(own))
    throw new No(`"${path}" isn't a file or folder in the repo, by its path there`);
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

/** The files of the commit `base` in a new folder, with the packages the clone has. */
function fill(name: string, base: string): void {
  const dir = folderOf(name);
  mkdirSync(dir);
  git(["read-tree", "--reset", "-u", base], { dir, index: `${dir}.index` });
  // Real copies, which cost no room on a disk that can share blocks, as a Mac's: two test runs may write in them.
  const how = { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE };
  for (const path of packages()) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    cpSync(join(clone, path), join(dir, path), { ...how, filter: () => true }); // without one, `mode` is passed over
  }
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
checks with \`${ME} run <name> <script> [<file>]\` (${scripts.join(", ")}); no commit, and no git.
Nobody works in your own folder meanwhile. As each is done, one after another, read \`${ME} diff <name>\`, then
\`${ME} join <name> --message "<commit message>" --check "<script> <its tests>"\``;
}

/** Runs a script of the copy's package.json in it. */
function runIn(name: string, [script = "", ...more]: string[]): boolean {
  if (!scripts.includes(script))
    throw new No(`"${script}" isn't a script this run may start: ${scripts.join(", ")}`);
  const cwd = folderOf(name);
  const env = { ...process.env, pnpm_config_workspace_dir: cwd };
  return spawnSync("pnpm", ["run", script, ...more], { cwd, env, stdio: "inherit" }).status === 0;
}

interface Change {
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
    return [{ mode, blob, path: fields[i + 1] as string }];
  });
}

/** The files of a copy as a tree. Read anew: what is in the folder of the copies, a helper could have written. */
function treeOf(name: string, base: string, index: string): string {
  const where = { dir: folderOf(name), index };
  away(index);
  git(["read-tree", base], where);
  const but = packages(where, "--exclude-standard").map((path) => `:(exclude,literal)${path}`);
  git(["-c", "advice.addEmbeddedRepo=false", "add", "-A", "--", ".", ...but], where);
  return git(["write-tree"], where).trim();
}

const PLAIN = /^(100644|100755|000000)$/;

/** Why a copy's changes can't go beside the others', in what was changed since by them or the lead. */
function notApart({ own }: Copy, made: Change[], since: Change[]): string | undefined {
  const paths = (all: Change[]) => all.map(({ path }) => path);
  const taken = new Set(paths(since).map(folded));
  const beyond = made.filter(({ path }) => !own.some((one) => isIn(path, one)));
  const why: [Change[], string][] = [
    [beyond, `it changed files that aren't its own (${own.join(", ")})`],
    [made.filter(({ path }) => isShared(path)), "it changed files that are for you alone"],
    [made.filter(({ mode }) => !PLAIN.test(mode)), "it made a link or a repository"],
    [made.filter(({ path }) => taken.has(folded(path))), "others changed the same files since"],
  ];
  const [found, said] = why.find(([all]) => all.length) ?? [];
  return found && `${said}: ${some(paths(found))}`;
}

/** The tree of `base` with those changes made. */
function madeOn(base: string, made: Change[]): string {
  const index = join(copies, ".whole.index");
  away(index);
  git(["read-tree", base], { index });
  const gone = made.filter(({ mode }) => mode === "000000"); // first: a folder may stand where a file was
  const all = [...gone, ...made.filter((one) => !gone.includes(one))];
  const input = all.map(({ mode, blob, path }) => `${mode} ${blob}\t${path}\0`).join("");
  git(["update-index", "-z", "--index-info"], { index, input });
  return git(["write-tree"], { index }).trim();
}

/** Puts these files of the clone as the last commit has them: a join that was cut off may have written some. */
function putBack(commit: string): void {
  const paths = changes(`${commit}^`, commit).map(({ path }) => path);
  const had = new Set(names(git(["ls-tree", "-r", "-z", "--name-only", "HEAD"])));
  for (const path of paths) if (!had.has(path)) rmSync(join(clone, path), { force: true });
  const input = paths.filter((path) => had.has(path)).join("\0");
  const from = ["--source=HEAD", "--staged", "--worktree"];
  const them = [...from, "--pathspec-from-file=-", "--pathspec-file-nul"];
  if (input) git(["--literal-pathspecs", "restore", ...them], { input });
}

/** Ends a copy: what it holds is on the branch, or isn't wanted. */
function end(now: Known, name: string, how: "joined" | "dropped"): void {
  (now.copies[name] as Copy).ended = how;
  delete now.joining;
  keep(now);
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
    putBack(commit);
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
    git(["merge", "--ff-only", "--quiet", commit]);
  } catch (error) {
    putBack(commit);
    keep(now);
    throw error;
  }
  end(now, name, "joined");
}

/** Has the checks run on the lead's commit with this part in it, in the copy: the lead's own files stay as they are. */
function check(
  now: Known,
  name: string,
  { base, tree, checks }: Record<"base" | "tree", string> & { checks: string[] },
) {
  git(["read-tree", "--reset", "-u", tree], {
    dir: folderOf(name),
    index: `${folderOf(name)}.index`,
  });
  (now.copies[name] as Copy).base = base; // so what the others did isn't taken for its own
  keep(now);
  const failed = checks.find((one) => !runIn(name, one.trim().split(/\s+/)));
  if (failed)
    throw new No(
      `\`${failed}\` fails with it on top of what is joined. Have it put right in its copy, then join it again. Your own folder is as it was`,
    );
}

function diff(name: string): string {
  const { base } = copyOf(name, known());
  const tree = treeOf(name, base, `${folderOf(name)}.index`);
  return (
    git(["diff", "--no-ext-diff", "--no-textconv", base, tree]) || "Nothing has changed in it."
  );
}

function joinPart(name: string, message: string, checks: string[]): string {
  const now = settled(known());
  const copy = copyOf(name, now);
  if (!message.trim() || !checks.length) throw new No(`it needs a message and a check\n${USAGE}`);
  const base = head();
  const made = changes(copy.base, treeOf(name, copy.base, `${folderOf(name)}.index`));
  if (!made.length) throw new No("nothing in its copy has changed");
  const why = notApart(copy, made, changes(copy.base, base));
  if (why) {
    copy.ended = "refused";
    keep(now);
    throw new No(
      `${why}. It can't be joined any more: once no copy is out, have it done again in your own folder, on top of the rest. What it made stays in ${folderOf(name)}, to read`,
    );
  }
  const tree = madeOn(base, made);
  check(now, name, { base, tree, checks });
  if (head() !== base) throw new No("your branch moved on while its checks ran: join it again");
  const commit = git(["commit-tree", tree, "-p", base], { input: message }).trim();
  land(now, name, commit);
  const left = out(now);
  const next = left.length
    ? `Still out: ${left.join(", ")}.`
    : "None is out any more: run the checks for the whole, as for any change.";
  return `Joined ${name} as ${commit.slice(0, 8)}: ${some(made.map(({ path }) => path))}. ${next}`;
}

function drop(name: string): string {
  const now = settled(known());
  outOf(name, now);
  end(now, name, "dropped");
  return `Dropped ${name}, with all that was in its copy.`;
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

function told([what, ...words]: string[]): string {
  if (what === "make") return alone(() => make(words));
  const [name = "", ...rest] = words;
  if (what === "diff" && name) return alone(() => diff(name));
  if (what === "drop" && name) return alone(() => drop(name));
  if (what === "join" && name) {
    const text = { type: "string" } as const;
    const options = { message: text, check: { ...text, multiple: true } } as const;
    const { message = "", check: checks = [] } = parseArgs({ args: rest, options }).values;
    return alone(() => joinPart(name, message, checks));
  }
  if (what !== "run" || !name) throw new No(USAGE);
  copyOf(name, known());
  if (!runIn(name, rest)) process.exitCode = 1;
  return "";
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
