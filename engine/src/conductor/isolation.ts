// Isolation for a local worker (the Claude Code adapter's): an engine-owned bare mirror of the repo,
// a private clone per run that shares no file with the mirror or the user's checkout, and one
// hardened fetch that brings the run's branch back into the mirror, where the engine checks it
// and pushes it. The engine never touches the user's checkout, and never runs git with the
// worker's config. See docs/architecture.md, "Runs".
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, open, readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import type { Attempt, TicketKey } from "../api.ts";
import { claudeTemp, claudeTemps, outbox, RUN_TEMP_DIRS, runTemp } from "./claude-worker.ts";
import { checkPaths } from "./commit-paths.ts";
import { isFolder, moveAway, type Place, remove, removeAll } from "./delete.ts";
import { findPackages, trackedPackages } from "./packages.ts";
import { findSecret, isSecretFile } from "./secrets.ts";
import type { Saved } from "./worker.ts";

/** Where the engine keeps its mirrors and its runs' clones, and where a repo's origin is. */
export interface IsolationPlaces {
  /** `<mirrorsDir>/<owner>/<name>.git`: one bare mirror per repo. */
  mirrorsDir: string;
  /** `<workDir>/<owner>/<name>/issue-<n>-<a>`: one clone per run (the attempt's `worktree`). */
  workDir: string;
  /** The repo's URL on GitHub; tests point it at a local repository. */
  remote?: (repo: string) => string;
}

const github = (repo: string) => `https://github.com/${repo}.git`;

/**
 * git with no global or system config (so none of the user's helpers, hooks or rewrites), no
 * replace refs, no lazy fetching from a promisor remote, and no prompt.
 */
export const hardened = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  ...env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_NO_REPLACE_OBJECTS: "1",
  GIT_NO_LAZY_FETCH: "1",
  GIT_TERMINAL_PROMPT: "0",
});

/**
 * No `git maintenance` after a fetch: git detaches it, so it outlives the command, and one still
 * writing in a throwaway repo's `.git` makes deleting that folder fail (ENOTEMPTY).
 */
export const NO_MAINTENANCE = ["-c", "maintenance.auto=false"];

/**
 * On every git command the engine runs: no hooks, no fsmonitor, no background maintenance, only
 * local and HTTPS remotes.
 */
export const SAFE = [
  ...NO_MAINTENANCE,
  ...["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"],
  ...["-c", "protocol.allow=never", "-c", "protocol.file.allow=always"],
  ...["-c", "protocol.https.allow=always"],
];
/** For the mirror's talk with GitHub: gh's login, the one credential the engine uses. */
const CREDENTIALS = ["-c", "credential.helper=", "-c", "credential.helper=!gh auth git-credential"];

/** The most a run may push: commits, and bytes of new objects. */
export const PUSH_LIMITS = { commits: 100, bytes: 20 * 1024 * 1024 };

/**
 * Runs git, killing it and everything it started (its process group) past `timeoutMs`, so a
 * hostile repository (a FIFO where an object should be, say) can't hang the engine. Answers its
 * stdout; a failure names the subcommand and git's last lines.
 */
export async function git(
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
  signal?: AbortSignal,
  heard?: (said: string) => void,
) {
  return (await gitBytes(args, env, timeoutMs, undefined, signal, heard)).toString("utf8");
}

/**
 * As git, with `input` on its stdin, answering stdout's bytes. `signal` kills its process group. `heard`
 * gets what a git that succeeded said beside its answer, such as what it couldn't read and passed over.
 */
export function gitBytes(
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
  input?: string | Buffer,
  signal?: AbortSignal,
  heard?: (said: string) => void,
): Promise<Buffer> {
  signal?.throwIfAborted();
  const what = args.find((arg) => /^[a-z][a-z-]*$/.test(arg) && arg !== "-C") ?? "git";
  return new Promise((resolve, reject) => {
    const stdin = input === undefined ? "ignore" : "pipe";
    const child = spawn("git", args, { env, detached: true, stdio: [stdin, "pipe", "pipe"] });
    child.stdin?.on("error", () => {}); // git exited before reading it all: its exit says why
    child.stdin?.end(input);
    const out: Buffer[] = [];
    let err = "";
    let size = 0;
    const kill = () => {
      try {
        process.kill(-(child.pid as number), "SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      kill();
      reject(new Error(`git ${what} took over ${timeoutMs / 1000} s`));
    }, timeoutMs);
    signal?.addEventListener("abort", kill, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64 * 1024 * 1024) kill();
      else out.push(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      err = `${err}${chunk}`.slice(heard ? -1024 * 1024 : -4000);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      const lines = err.split("\n").filter((line) => line.trim() && !line.startsWith("hint:"));
      const last = lines.slice(-3).join(" / ");
      if (code === 0) {
        heard?.(err);
        resolve(Buffer.concat(out));
      } else
        reject(Object.assign(new Error(`git ${what} failed${last ? `: ${last}` : ""}`), { code }));
    });
  });
}

/** Runs one piece of work at a time per key: git on one mirror from several runs at once. */
const queues = new Map<string, Promise<unknown>>();
export function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(work);
  queues.set(key, next);
  return next;
}

export const mirrorOf = (places: IsolationPlaces, repo: string) =>
  join(places.mirrorsDir, `${repo}.git`);

/** The ref a run's branch lands on in the mirror, before it is checked and pushed. */
export const incomingRef = (attempt: Attempt) =>
  `refs/istack/incoming/${attempt.number}-${attempt.attempt}`;

/**
 * The repo's mirror, cloned the first time (bare, no automatic gc, no hooks, every object
 * checked), then fetched with `--prune`. Answers the default branch, as GitHub says it.
 */
async function refreshMirror(mirror: string, url: string, env: NodeJS.ProcessEnv): Promise<string> {
  const safe = hardened(env);
  if (!(await lstat(join(mirror, "HEAD")).catch(() => null))) {
    await mkdir(dirname(mirror), { recursive: true, mode: 0o700 });
    const config = ["gc.auto=0", "core.hooksPath=/dev/null", "transfer.fsckObjects=true"];
    const clone = ["clone", "--bare", "--quiet", ...config.flatMap((one) => ["--config", one])];
    await git([...SAFE, ...CREDENTIALS, ...clone, url, mirror], safe, 600_000);
  }
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...CREDENTIALS, ...args], safe);
  // Each time, so a mirror an engine stopped mid-clone still fetches every branch from `url`.
  await g("remote", "set-url", "origin", url);
  await g("config", "--replace-all", "remote.origin.fetch", "+refs/heads/*:refs/heads/*");
  await g("fetch", "--quiet", "--prune", "--no-tags", "origin");
  const head = await g("ls-remote", "--symref", "origin", "HEAD");
  const branch = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(head)?.[1];
  if (!branch) throw new Error(`${url} has no default branch`);
  await g("symbolic-ref", "HEAD", `refs/heads/${branch}`);
  return branch;
}

/** The repo's mirror and default branch, as GitHub has them now, for what the engine does itself. */
export async function freshMirror(places: IsolationPlaces, repo: string, env: NodeJS.ProcessEnv) {
  const mirror = mirrorOf(places, repo);
  const branch = await refreshMirror(mirror, (places.remote ?? github)(repo), env);
  return { mirror, branch };
}

/**
 * Pushes a commit of the engine's own from the mirror to `branch` on GitHub: never forced, so it only
 * makes the branch or moves it forward.
 */
export async function pushOwn(
  mirror: string,
  tip: string,
  branch: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const push = ["push", "--quiet", "--no-verify", "origin", `${tip}:refs/heads/${branch}`];
  await git(["-C", mirror, ...SAFE, ...CREDENTIALS, ...push], hardened(env), 300_000);
}

/** A run's private clone, as the engine made it: what harvest checks before it trusts it. */
export interface Clone {
  mirror: string;
  dir: string;
  gitDir: string;
  /** The repo's default branch. */
  defaultBranch: string;
  /** The branch it was cut from (the default one, or for a fix run its PR's), and where it started. */
  baseBranch: string;
  base: string;
  /** Its git folder's identity and config when made: a replaced folder or changed config fails. */
  identity: { dev: number; ino: number };
  config: string;
  tmp: string;
}

/**
 * Sets up a local run's isolation, the one function the Claude Code adapter calls for it: the
 * mirror refreshed, then a clone of its default branch over git's own transport (`--no-local`,
 * never the default local clone, which hardlinks objects), on the run's branch, with no remote. A
 * fix run's clone is of its PR's branch, as it is.
 * What is at its path already isn't touched, and fails it: makeRoom (unsaved.ts) comes first.
 * A clone that shares a file with anything (`find -links +1`) is refused. Then the run's temp
 * folder (runTemp), with a `pnpm` that runs the repo's pinned pnpm through npm. `at` is an earlier commit
 * of that branch to start from: where a run on another machine did.
 */
export async function isolatedClone(
  places: IsolationPlaces,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  at?: string,
): Promise<Clone> {
  const mirror = mirrorOf(places, attempt.repo);
  const url = (places.remote ?? github)(attempt.repo);
  const dir = attempt.worktree;
  const safe = hardened(env);
  await removeRunTemp(places, attempt); // what a crashed engine left; its copy's path is for makeRoom
  const { defaultBranch, baseBranch } = await serial(mirror, async () => {
    const defaultBranch = await refreshMirror(mirror, url, env);
    const baseBranch = attempt.fix_pr ? attempt.branch : defaultBranch;
    await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
    const clone = ["clone", "--quiet", "--no-local", "--single-branch", "-b", baseBranch];
    await git([...SAFE, ...clone, "--config", "core.hooksPath=/dev/null", mirror, dir], safe);
    return { defaultBranch, baseBranch };
  });
  const g = (...args: string[]) => git(["-C", dir, ...SAFE, ...args], safe);
  if (baseBranch !== attempt.branch) await g("switch", "--quiet", "-c", attempt.branch);
  await g("remote", "remove", "origin");
  if (at) await g("reset", "--quiet", "--hard", `${at}^{commit}`);
  const base = (await g("rev-parse", "HEAD")).trim();
  const shared = await linkedFile(dir);
  if (shared) throw new Error(`its clone shares a file with another (${shared})`);
  const gitDir = join(dir, ".git");
  const { dev, ino } = await lstat(gitDir);
  const config = await readFile(join(gitDir, "config"), "utf8");
  const tmp = await makeTemp(attempt, dir, await gitIdentity(env));
  const made = { mirror, dir, gitDir, defaultBranch, baseBranch, base };
  return { ...made, identity: { dev, ino }, config, tmp };
}

/** The default branch's AGENTS.md: the worker's rules, never a PR's own copy. */
export const defaultRules = (clone: Clone, env: NodeJS.ProcessEnv): Promise<string | null> => {
  const file = `refs/heads/${clone.defaultBranch}:AGENTS.md`;
  return git(["-C", clone.mirror, ...SAFE, "show", file], hardened(env)).catch(() => null);
};

/** The default branch's commit, as the mirror has it. */
export const defaultTip = async (clone: Clone, env: NodeJS.ProcessEnv): Promise<string> =>
  (
    await git(
      ["-C", clone.mirror, ...SAFE, "rev-parse", `refs/heads/${clone.defaultBranch}`],
      hardened(env),
    )
  ).trim();

/** The most of what changed since that a run is told by name. */
const MOST_NEWS = 40;

/**
 * What came into the default branch, or onto the commit `to` of another, after the commit `from`: the
 * changes' titles and the files they touched, the newest first and at most MOST_NEWS of each; "" for
 * nothing, null when git can't say.
 */
export async function changedSince(
  clone: Clone,
  from: string,
  env: NodeJS.ProcessEnv,
  to?: string,
): Promise<string | null> {
  if (!/^[0-9a-f]{40}$/.test(from)) return null;
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  try {
    const tip = to ?? (await defaultTip(clone, env));
    if (tip === from) return "";
    await g("merge-base", "--is-ancestor", from, tip);
    const titles = await g("log", "--first-parent", "--format=%h %s", `${from}..${tip}`);
    const files = await g("diff", "--name-only", "--no-ext-diff", from, tip);
    const some = (text: string) => {
      const lines = text.split("\n").filter(Boolean);
      const more = lines.length - MOST_NEWS;
      return [...lines.slice(0, MOST_NEWS), ...(more > 0 ? [`and ${more} more`] : [])].join("\n");
    };
    return `Changes:\n${some(titles)}\n\nFiles:\n${some(files)}`;
  } catch {
    return null;
  }
}

/** Files pnpm reads its packages, settings and code from, in any folder. */
const PACKAGE_FILE = /^(package\.(json5?|yaml)|pnpm-[^/]*|\.npmrc|\.pnpmfile\.[^/]*)$/i;

/**
 * Why the engine mustn't run pnpm, outside any sandbox, in a fix run's clone; null when it may.
 * An earlier worker wrote the PR's tree: a file pnpm reads, a link it would write through or a
 * `node_modules` of its own, changed since the default branch, could make the engine run or
 * overwrite anything.
 */
export async function unsafeToInstall(clone: Clone, env: NodeJS.ProcessEnv) {
  const range = `refs/heads/${clone.defaultBranch}...${clone.base}`;
  const diff = ["diff", "--raw", "-z", "--no-renames", "--no-ext-diff", range];
  return unsafePackages(await git(["-C", clone.mirror, ...SAFE, ...diff], hardened(env)));
}

/** The same of a `git diff --raw -z` since the default branch. */
export function unsafePackages(raw: string): string | null {
  const fields = raw.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode] = (fields[i] as string).split(" ");
    const path = fields[i + 1] as string;
    const parts = path.split("/");
    if (mode === "120000") return `its PR adds a link, ${path}`;
    if (PACKAGE_FILE.test(parts.at(-1) ?? "") || /(^|\/)node_modules(\/|$)/i.test(path)) {
      return `its PR changes ${path}`;
    }
  }
  return null;
}

/** A file in `dir` with more than one link, or null. */
export const linkedFile = (dir: string) => findFirst(dir, ["-type", "f", "-links", "+1"]);

/** The first path under `dir` that `find` matches with `test`, relative to `dir`, or null. */
const findFirst = async (dir: string, test: string[]) => (await findAll(dir, test))[0] ?? null;

/** Every path under `dir` that `find` matches with `test`, relative to `dir`. */
async function findAll(dir: string, test: string[]): Promise<string[]> {
  const found = await new Promise<string>((resolve, reject) => {
    const find = spawn("find", [dir, ...test, "-print0"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let out = "";
    find.stdout.on("data", (chunk) => {
      out += chunk;
    });
    find.once("error", reject);
    // It fails for a folder it may not open, too, and has found the rest then.
    find.once("close", (_, signal) =>
      signal ? reject(new Error(`find was stopped (${signal})`)) : resolve(out),
    );
  });
  const paths = found.split("\0").filter(Boolean);
  return paths.map((path) => relative(dir, path));
}

/** For `git ls-files`, the files the repo tracks in a `node_modules`. */
export const IN_PACKAGES = ["--", ":(glob)**/node_modules/**"];

/** Leaves out the folders below `dir` that an install makes, for `git add` and `ls-files` after `--`. */
export async function butPackages(dir: string, tracked: ReadonlySet<string>): Promise<string[]> {
  const found = await findAll(dir, [...findPackages(dir, tracked), "-prune"]);
  return found.map((path) => `:(exclude,literal)${path}`);
}

/** The folders below `dir` that are repositories of their own, but for packages. */
export async function innerRepos(dir: string, tracked: ReadonlySet<string>): Promise<string[]> {
  const packages = [...findPackages(dir, tracked), "-prune", "-o"];
  const found = await findAll(dir, [...packages, "-iname", ".git"]);
  const own = (path: string) => path === "." || path.startsWith(".git/");
  return found
    .map(dirname)
    .filter((path) => !own(path))
    .toSorted();
}

/**
 * The worker's own global git config: the user's name and email (from the engine's git), nothing
 * else of theirs; the sandbox hides `~/.gitconfig` (runEnv points GIT_CONFIG_GLOBAL here).
 */
async function gitIdentity(env: NodeJS.ProcessEnv): Promise<string> {
  const get = (key: string) =>
    git(["config", "--global", "--get", key], env).then(
      (value) => value.trim(),
      () => "",
    );
  const [name, email] = [await get("user.name"), await get("user.email")];
  const safe = (value: string) => value.replace(/["\\\n]/g, "");
  return name && email ? `[user]\n\tname = "${safe(name)}"\n\temail = "${safe(email)}"\n` : "";
}

/** The clone's package.json, read without following a link a PR put there; {} when it has none. */
export async function packageJson(dir: string) {
  const text = await readOutboxFile(join(dir, "package.json"), 1024 * 1024);
  return JSON.parse(text ?? "{}") as { packageManager?: string; scripts?: Record<string, string> };
}

/** `text` as one word of a shell script. */
const shellWord = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/**
 * `bin/pnpm` of a run's temp folder: npm fetches the one the repo pins (`packageManager`, which may say
 * anything), else the current one, and runs it where the caller is. npm itself is run in `npm`, a folder
 * of the engine's with nothing in it, because it obeys the `.npmrc` of the folder it runs in
 * (`script-shell` names a program to run) and finds programs in its `node_modules/.bin`: there, both
 * would be the repo's. With ISTACK_KEEP_PNPM, which the engine's pre-install sets before an agent
 * starts, it leaves that pnpm in `npm`, which the sandbox keeps as it is (RUN_TEMP_DENIED): the one in
 * npm's cache any program there could have changed.
 */
export function pnpmProgram(json: { packageManager?: string } | null, npm: string): string {
  const pinned = String(json?.packageManager ?? "").replace(/\+.*$/, "");
  const wanted = /^pnpm@[0-9][\w.-]*$/.test(pinned) ? pinned : "pnpm";
  return `#!/bin/sh
here=$PWD
own=${shellWord(join(npm, "node_modules", ".bin", "pnpm"))}
cd ${shellWord(npm)} || exit 1
if [ -n "$ISTACK_KEEP_PNPM" ] && [ ! -x "$own" ]; then
  npm install --no-save --no-package-lock --no-audit --no-fund --loglevel=error ${wanted} >/dev/null || exit 1
fi
[ -x "$own" ] && cd "$here" && exec "$own" "$@"
exec npm exec --yes --package=${wanted} -- sh -c 'cd "$0" && exec pnpm "$@"' "$here" "$@"
`;
}

/**
 * The run's temp folder: the folders runEnv names, an empty npm config, and `bin/pnpm`, the version
 * that the package.json in `dir` pins.
 */
export async function makeTemp(
  attempt: Pick<Attempt, "log" | "session">,
  dir: string,
  identity: string,
): Promise<string> {
  const tmp = runTemp(attempt.log);
  for (const name of ["", ...RUN_TEMP_DIRS, "bin", "npm"]) {
    await mkdir(join(tmp, name), { recursive: true, mode: 0o700 });
  }
  await chmod(tmp, 0o700);
  await mkdir(claudeTemp(attempt.session), { mode: 0o700 }); // fails if anything is there
  await writeFile(join(tmp, "npmrc"), "", { mode: 0o600 });
  await writeFile(join(tmp, "gitconfig"), identity, { mode: 0o600 });
  await writeFile(join(tmp, "npm", "package.json"), "{}"); // npm looks no further up than this
  const pnpm = pnpmProgram(await packageJson(dir).catch(() => null), join(tmp, "npm"));
  await writeFile(join(tmp, "bin", "pnpm"), pnpm, { mode: 0o755 });
  return tmp;
}

/** What may be in a clone's git folder that points git elsewhere or changes what it reads. */
const NEVER_IN_CLONE_GIT = [
  "commondir",
  "config.worktree",
  "objects/info/alternates",
  "objects/info/http-alternates",
  "info/grafts",
  "shallow",
];

/**
 * Refuses a clone whose git folder isn't the one the engine made: replaced (a gitfile, another
 * folder), its config changed, or holding a file that points git at other objects or history.
 * The sandbox denies the worker all of these; this holds even where it didn't.
 */
async function checkCloneGit(clone: Clone): Promise<void> {
  const now = await lstat(clone.gitDir).catch(() => null);
  const same =
    now?.isDirectory() && now.dev === clone.identity.dev && now.ino === clone.identity.ino;
  if (!same) throw new Error("its clone's .git was replaced");
  const config = await readOutboxFile(join(clone.gitDir, "config"), 64 * 1024).catch(() => null);
  if (config !== clone.config) throw new Error("its clone's git config was changed");
  await checkGitFiles(clone.gitDir);
}

/** Refuses a clone's git folder with anything in it that points git elsewhere, or could hang it. */
export async function checkGitFiles(gitDir: string): Promise<void> {
  for (const name of NEVER_IN_CLONE_GIT) {
    if (await lstat(join(gitDir, name)).catch(() => null)) {
      throw new Error(`its clone has .git/${name}`);
    }
  }
  // git makes only folders and regular files there; a link or a FIFO could hang or redirect it.
  const odd = await findFirst(gitDir, [
    "(",
    "-type",
    "l",
    "-o",
    "!",
    "-type",
    "f",
    "!",
    "-type",
    "d",
    ")",
  ]);
  if (odd) throw new Error(`its clone's .git holds a link or special file (${odd})`);
}

/** git's own upload-pack, by full path: never one the worker's PATH or config names. */
let uploadPack: Promise<string> | undefined;
const gitUploadPack = (env: NodeJS.ProcessEnv) => {
  uploadPack ??= git(["--exec-path"], env).then((path) => `'${path.trim()}/git-upload-pack'`);
  return uploadPack;
};

/**
 * Snapshots the run's branch into the mirror (`incomingRef`), in one hardened fetch from the
 * clone's git folder: no global or system config, no hooks, every object checked, upload-pack
 * strict and with a timeout, the whole fetch killed past `timeoutMs`. Only that one ref
 * crosses. Answers the commit it got. Everything after this reads the mirror, not the clone.
 */
export async function harvest(
  clone: Clone,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
): Promise<string> {
  await checkCloneGit(clone);
  const safe = hardened(env);
  const ref = incomingRef(attempt);
  await fetchFrom(clone, [`+refs/heads/${attempt.branch}:${ref}`], env, timeoutMs);
  return (await git(["-C", clone.mirror, "rev-parse", "--verify", `${ref}^{commit}`], safe)).trim();
}

/** One hardened fetch from a clone's checked git folder into `mirror` (harvest says how). */
export async function fetchFrom(
  { mirror, gitDir }: Pick<Clone, "mirror" | "gitDir">,
  refspecs: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  heard?: (said: string) => void,
): Promise<void> {
  const safe = hardened(env);
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-recurse-submodules"];
  const quiet = ["--no-write-fetch-head", "--no-auto-maintenance"];
  const pack = `--upload-pack=${await gitUploadPack(safe)} --strict --timeout=60`;
  const checked = ["-c", "transfer.fsckObjects=true"];
  const args = ["-C", mirror, ...SAFE, ...checked, ...fetch, ...quiet, pack];
  await git([...args, gitDir, ...refspecs], safe, timeoutMs, undefined, heard);
}

/** The ref a run's saved work stands on in the mirror (saveWork). */
export const savedRef = ({ number, attempt }: TicketKey & { attempt: number }) =>
  `refs/istack/saved/${number}-${attempt}`;

/** The tag an earlier try's saved work has in a run's clone. */
export const SAVED_TAG = "saved-work";

/** Who the commits the engine makes itself are by: a run's uncommitted work, its skill edit, and an undo. */
export const SAVER = Object.fromEntries(
  ["AUTHOR", "COMMITTER"].flatMap((who) => [
    [`GIT_${who}_NAME`, "iStack"],
    [`GIT_${who}_EMAIL`, "istack@localhost"],
  ]),
);

/** Where a run's work is checked before any of it is in the mirror (quarantine). */
export const quarantineOf = (mirror: string, attempt: Attempt) =>
  join(mirror, `saving-${attempt.number}-${attempt.attempt}`);

/**
 * Brings what GitHub has now into a throwaway repo at `dir` (besideMirror), as `refs/github/…`: every
 * branch, and what these pull requests held, which GitHub keeps once their branches are gone.
 */
export async function fetchGithub(
  dir: string,
  places: Pick<IsolationPlaces, "remote">,
  { repo, prs }: { repo: string; prs: number[] },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const url = (places.remote ?? github)(repo);
  const checked = ["-c", "transfer.fsckObjects=true"];
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", url];
  const refs = ["heads", ...prs.map((pr) => `pull/${pr}`)];
  const specs = refs.map((one) => `+refs/${one}/*:refs/github/${one}/*`);
  const args = ["-C", dir, ...SAFE, ...CREDENTIALS, ...checked, ...fetch, ...specs];
  await git(args, hardened(env), 600_000);
}

/** The ids of the tags GitHub has now, each with that of what it is on. */
export async function githubTags(
  places: Pick<IsolationPlaces, "remote">,
  repo: string,
  env: NodeJS.ProcessEnv,
): Promise<Set<string>> {
  const url = (places.remote ?? github)(repo);
  const args = [...SAFE, ...CREDENTIALS, "ls-remote", "--quiet", "--tags", url];
  const said = await git(args, hardened(env));
  return new Set(said.split("\n").map((line) => line.split("\t", 1)[0] ?? ""));
}

/** Makes a throwaway bare repo at `dir` that reads the mirror's objects and writes only its own. */
export async function besideMirror(dir: string, mirror: string, env: NodeJS.ProcessEnv) {
  await git([...SAFE, "init", "--quiet", "--bare", "--template=", dir], hardened(env));
  await mkdir(join(dir, "objects", "info"), { recursive: true });
  await writeFile(join(dir, "objects", "info", "alternates"), `${join(mirror, "objects")}\n`);
}

/**
 * The clone, its `mirror` a throwaway repo that reads the real one's objects and writes only its own:
 * what is refused there is deleted with it (saveWork; discard, after a crash).
 */
async function quarantine(clone: Clone, attempt: Attempt, env: NodeJS.ProcessEnv): Promise<Clone> {
  const mirror = quarantineOf(clone.mirror, attempt);
  await remove(mirror, { in: clone.mirror });
  await besideMirror(mirror, clone.mirror, env);
  return { ...clone, mirror };
}

/**
 * A commit on `tip` of the clone's files as they are, or `tip` when nothing is uncommitted. Made in
 * the quarantine, with an index there, so nothing in the clone's git folder is read and nothing in its
 * files runs. Left out: what the repo ignores, any `node_modules` it has no file in, and any repository
 * inside the clone; `left` says so when that leaves out files of the branch. Refused: a tip with a
 * submodule (git would run in it), a file with another link to it, which could be one the worker may
 * not read, and more than PUSH_LIMITS allows.
 */
async function commitRest(
  { mirror, dir }: Clone,
  attempt: Attempt,
  tip: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ commit: string; left: string | null }> {
  const own = { ...hardened(env), ...SAVER, GIT_INDEX_FILE: join(mirror, "saving.index") };
  const paths = [`--git-dir=${mirror}`, `--work-tree=${dir}`];
  const g = async (...args: string[]) =>
    (await git([...paths, "-c", "core.bare=false", ...SAFE, ...args], own, timeoutMs)).trim();
  const files = async (...args: string[]) =>
    (await g("ls-files", "-z", ...args)).split("\0").filter(Boolean);
  if (!(await lstat(dir)).isDirectory()) throw new Error("its clone was replaced");
  if (/^160000 /m.test(await g("ls-tree", "-r", tip)))
    throw new Error("its branch has a submodule");
  await g("read-tree", tip);
  const tracked = trackedPackages(await files(...IN_PACKAGES));
  const packages = [...findPackages(dir, tracked), "-prune", "-o"];
  const linked = await findFirst(dir, [...packages, "-type", "f", "-links", "+1"]);
  if (linked) throw new Error(`its clone shares a file with another (${linked})`);
  const inner = await innerRepos(dir, tracked);
  const but = inner.map((path) => `:(exclude,literal)${path}`);
  const work = ["--", ".", ...(await butPackages(dir, tracked)), ...but];

  const changed = await files("--others", "--modified", "--exclude-standard", ...work);
  let bytes = 0;
  for (const path of new Set(changed)) {
    bytes += (await lstat(join(dir, path)).catch(() => null))?.size ?? 0;
  }
  if (bytes > PUSH_LIMITS.bytes)
    throw new Error(`what it hadn't committed holds ${bytes} bytes, over ${PUSH_LIMITS.bytes}`);
  const within = inner.map((path) => `:(literal)${path}`);
  const [skipped] = within.length ? await files("--", ...within) : [];
  const left = skipped ? `left out files of its branch in a folder never saved: ${skipped}` : null;
  await g("add", "-A", ...work);
  const tree = await g("write-tree");
  if (tree === (await g("rev-parse", `${tip}^{tree}`))) return { commit: tip, left };
  const what = `Unfinished work of attempt ${attempt.attempt} on #${attempt.number}`;
  return { commit: await g("commit-tree", tree, "-p", tip, "-m", what), left };
}

/** Whether a run's saved work differs from where it started and from all its ticket saved before. */
async function isFurther(
  clone: Clone,
  { number, attempt }: Attempt,
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const g = async (...args: string[]) =>
    (await git(["-C", clone.mirror, ...SAFE, ...args], hardened(env))).trim();
  const refs = ["--format=%(tree) %(refname)", `refs/istack/saved/${number}-*`];
  const saved = (await g("for-each-ref", ...refs)).split("\n").map((line) => line.split(" "));
  const mine = `refs/istack/saved/${number}-${attempt}`;
  const others = saved.filter(([, ref]) => ref !== mine).map(([tree]) => tree);
  const tree = await g("rev-parse", `${mine}^{tree}`);
  return ![await g("rev-parse", `${clone.base}^{tree}`), ...others].includes(tree);
}

/**
 * Saves the work of a run that handed in no PR in the mirror (savedRef): its commits and, on top, what
 * it left uncommitted (commitRest), if they pass all a push must (checkIncoming), the secret scan
 * included. When what is uncommitted doesn't, or can't be read safely, its commits alone. Null when
 * it did nothing. All of it is read and checked in a quarantine, so the mirror never holds what is
 * refused, and nothing leaves this machine. With `whole`, all of it is committed already, but for what
 * that says of the rest.
 */
export async function saveWork(
  clone: Clone,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
  whole?: { left: string | null },
): Promise<Saved | null> {
  const apart = await quarantine(clone, attempt, env);
  const ref = savedRef(attempt);
  const keep = async (commit: string, lost: string | null): Promise<Saved | null> => {
    if (commit === clone.base) return lost === null ? null : { saved: null, lost, further: false };
    await checkIncoming(apart, commit, env);
    await git(["-C", apart.mirror, ...SAFE, "update-ref", ref, commit], hardened(env));
    const move = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", apart.mirror];
    await git(["-C", clone.mirror, ...SAFE, ...move, `+${ref}:${ref}`], hardened(env), timeoutMs);
    return { saved: commit, lost, further: await isFurther(clone, attempt, env) };
  };
  try {
    const tip = await harvest(apart, attempt, env, timeoutMs);
    try {
      const { commit, left } = whole
        ? { commit: tip, ...whole }
        : await commitRest(apart, attempt, tip, env, timeoutMs);
      return await keep(commit, left);
    } catch (error) {
      const lost = (error as Error).message;
      return await keep(tip, lost).catch(() => ({ saved: null, lost, further: false }));
    }
  } finally {
    await remove(apart.mirror, { in: clone.mirror });
  }
}

/**
 * Puts an earlier try's saved work in a run's clone, as the tag SAVED_TAG; nothing is checked out.
 * Answers whether the branch the run starts from has moved on since that work began.
 */
export async function bringSaved(
  { mirror, dir, base }: Clone,
  saved: TicketKey & { attempt: number },
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const g = (...args: string[]) => git(["-C", dir, ...SAFE, ...args], hardened(env));
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", mirror];
  await g(...fetch, `${savedRef(saved)}:refs/tags/${SAVED_TAG}`);
  return (await g("merge-base", base, `refs/tags/${SAVED_TAG}`)).trim() !== base;
}

/**
 * Checks the snapshot before it is pushed: at least one commit, descending from where the clone
 * started, no merges (a merge could bring in a whole other history), within PUSH_LIMITS, and no
 * secret in anything it pushes (scanObjects).
 */
export async function checkIncoming(clone: Clone, tip: string, env: NodeJS.ProcessEnv) {
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  const range = `${clone.base}..${tip}`;
  const commits = Number((await g("rev-list", "--count", range)).trim());
  if (commits === 0) throw new Error("it asked for a PR but committed nothing");
  await g("merge-base", "--is-ancestor", clone.base, tip).catch(() => {
    throw new Error(`its branch doesn't start from ${clone.baseBranch}`);
  });
  if (commits > PUSH_LIMITS.commits) {
    throw new Error(`it made ${commits} commits, over ${PUSH_LIMITS.commits}`);
  }
  const bytes = Number((await g("rev-list", "--disk-usage", "--objects", range)).trim());
  if (bytes > PUSH_LIMITS.bytes)
    throw new Error(`its commits add ${bytes} bytes, over ${PUSH_LIMITS.bytes}`);
  if ((await g("rev-list", "--merges", range)).trim()) throw new Error("its branch has a merge");
  await countPaths(clone.mirror, clone.base, tip, env); // first: what follows lists every path
  await refuseGithubFiles(clone.mirror, range, env);
  const secret = await scanObjects(clone.mirror, range, env);
  if (secret) throw new Error(`its commits hold what looks like a secret: ${secret}`);
}

/** Refuses commits that change more paths than git can be asked to list (checkPaths). */
async function countPaths(mirror: string, base: string, tip: string, env: NodeJS.ProcessEnv) {
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const start = await g("rev-parse", "--verify", `${base}^{tree}`);
  // No merges and all from `base` (checkIncoming), so in this order each one's parent is before it.
  const each = ["rev-list", "--reverse", "--topo-order", "--no-commit-header", "--format=%T"];
  const trees = `${start}${await g(...each, `${base}..${tip}`)}`.split("\n").filter(Boolean);
  await checkPaths(trees, async (ids) => {
    const batch = ["-C", mirror, ...SAFE, "cat-file", "--batch"];
    const out = await gitBytes(batch, hardened(env), 120_000, `${ids.join("\n")}\n`);
    return Array.from(objects(out), ({ body }) => body);
  });
}

/**
 * Refuses a range in which any commit touches `.github/`, though a later one undoes it. A workflow
 * on a branch runs as soon as it is pushed, before anyone has looked at it, and can give itself
 * the right to push, to pass the required checks or to start a run that holds the Claude login.
 */
async function refuseGithubFiles(mirror: string, range: string, env: NodeJS.ProcessEnv) {
  const log = ["log", "-z", "--format=", "--name-only", "--no-renames", "--full-history", range];
  const args = ["-C", mirror, ...SAFE, ...log, "--", ":(top,icase).github"];
  const [path] = (await git(args, hardened(env))).split("\0");
  if (!path) return;
  throw new Error(
    `it changes ${path}. GitHub can run what is in .github as soon as it is pushed, before you have seen it, so nothing was pushed. Make that change yourself`,
  );
}

/**
 * The first secret in what `range` would push, or null: every file name any of its commits
 * touches (isSecretFile), every folder name, and every object it adds, read whole as bytes (not a diff, so a token
 * added in one commit and removed in the next still counts; commits with their messages).
 */
export async function scanObjects(mirror: string, range: string, env: NodeJS.ProcessEnv) {
  const g = (...args: string[]) => gitBytes(["-C", mirror, ...SAFE, ...args], hardened(env));
  const names = await g("log", "-z", "--format=", "--name-only", "--no-renames", range);
  const paths = names.toString("utf8").split("\0");
  const file = paths.find(isSecretFile);
  if (file) return `a credentials file, ${file}`;
  // Trees aren't scanned: their names are here. `-t` for folders, which an empty one needs.
  const folders = await g("log", "-z", "-t", "--format=", "--name-only", "--no-renames", range);
  const named = findSecret(folders.toString("utf8").replaceAll("\0", "\n"));
  if (named) return `${named} in a file name`;
  // One object a line, with the path it was found at (cut at a newline in it), for the reason.
  const listed = (await g("rev-list", "--objects", range)).toString("utf8").split("\n");
  const found = listed.filter(Boolean).map((line) => /^(\S+) ?(.*)$/.exec(line) ?? ["", "", ""]);
  const input = `${found.map(([, sha]) => sha).join("\n")}\n`;
  const batch = ["-C", mirror, ...SAFE, "cat-file", "--batch"];
  let n = 0;
  for (const { type, body } of objects(await gitBytes(batch, hardened(env), 120_000, input))) {
    const secret = type === "tree" ? null : findSecret(body);
    if (secret) return `${secret} in ${type === "blob" ? found[n]?.[2] : `a ${type} message`}`;
    n += 1;
  }
  return null;
}

/** The objects in `cat-file --batch` output, their bytes as latin1 text. Anything else throws. */
function* objects(out: Buffer): Generator<{ type: string; body: string }> {
  let at = 0;
  while (at < out.length) {
    const end = out.indexOf(10, at);
    const header = /^[0-9a-f]{40,64} (blob|tree|commit|tag) (\d+)$/.exec(
      out.toString("latin1", at, end < 0 ? out.length : end),
    );
    if (!header) throw new Error("couldn't read its commits");
    const size = Number(header[2]);
    yield { type: header[1] ?? "", body: out.toString("latin1", end + 1, end + 1 + size) };
    at = end + 1 + size + 1;
  }
}

/**
 * Pushes the checked commit to the run's branch on GitHub: full refs, never forced, no hooks. A fix
 * run's push is refused unless the branch is still where the run started: `--force-with-lease`
 * checks that on GitHub's side, so a branch deleted by a merge isn't made again. It can't rewrite
 * anything, since the commit descends from there (checkIncoming).
 */
export async function pushIncoming(
  clone: Clone,
  attempt: Attempt,
  tip: string,
  env: NodeJS.ProcessEnv,
) {
  const lease = `--force-with-lease=refs/heads/${attempt.branch}:${clone.base}`;
  const push = ["push", "--quiet", "--no-verify", ...(attempt.fix_pr ? [lease] : []), "origin"];
  const refspec = `${tip}:refs/heads/${attempt.branch}`;
  const args = ["-C", clone.mirror, ...SAFE, ...CREDENTIALS, ...push, refspec];
  await git(args, hardened(env), 300_000);
}

/** A file in a mirror that says since when it may hold work no ref names any more (pruneMirror). */
export const UNNAMED = "istack-unnamed";

/** Drops a ref of the mirror; what only it named goes later (pruneMirror). */
export const unname = (mirror: string, ref: string, env: NodeJS.ProcessEnv) =>
  serial(mirror, async () => {
    await writeFile(join(mirror, UNNAMED), "");
    await git(["-C", mirror, ...SAFE, "update-ref", "-d", ref], hardened(env));
  });

/**
 * Removes what a run left: its incoming ref and quarantine in the mirror, its clone unless `keepCopy`, and
 * its temp folder, by path, and only under the engine's own folders. A failure is answered, not thrown.
 */
export async function discard(
  places: IsolationPlaces,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  keepCopy = false,
): Promise<string | null> {
  const mirror = mirrorOf(places, attempt.repo);
  try {
    if (await lstat(join(mirror, "HEAD")).catch(() => null)) {
      await unname(mirror, incomingRef(attempt), env).catch(() => {});
      await remove(quarantineOf(mirror, attempt), { in: mirror });
    }
    // One outside the engine's own folders is refused.
    if (!keepCopy) await remove(attempt.worktree, { in: places.workDir });
    await removeRunTemp(places, attempt);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** The folder of runs' logs, briefs, outboxes and temp folders: beside their clones'. */
export const runsDirOf = ({ workDir }: Pick<IsolationPlaces, "workDir">) =>
  join(dirname(workDir), "runs");

/** Where Claude Code's temp folder of a run or a try is (claudeTemp). */
export const CLAUDE_TEMP: Place = {
  get in() {
    return claudeTemps();
  },
  named: /^ist-[0-9a-f]{8}$/,
};

/** Removes a run's temp folders: its own and Claude Code's. */
export async function removeRunTemp(
  places: Pick<IsolationPlaces, "workDir">,
  attempt: Pick<Attempt, "log" | "session">,
): Promise<void> {
  await remove(runTemp(attempt.log), { in: runsDirOf(places) });
  await remove(claudeTemp(attempt.session), CLAUDE_TEMP);
}

/** The most the engine reads of the PR the worker asks for. */
export const PR_LIMITS = { title: 1024, body: 64 * 1024 };

/** readUntrusted, as text. */
export const readOutboxFile = async (path: string, limit: number): Promise<string | null> =>
  (await readUntrusted(path, limit))?.toString("utf8") ?? null;

/**
 * What a run that has ended left in its outbox, out of its reach: a program of its that is still there
 * could swap the outbox, or have swapped it, for a link to the user's files or another run's. Moved the
 * first time it is asked for, to a name no sandbox lets anything write. A link, which moves without what
 * it leads to, goes, and then nothing was handed in.
 */
export async function takenBox(log: string): Promise<string> {
  const to = `${outbox(log)}.taken`;
  // One that is there already was taken before, maybe by an engine that has stopped since.
  if (await isFolder(to)) return to;
  await moveAway(outbox(log), to);
  if (await isFolder(to)) return to;
  await removeAll(to, { in: dirname(log) });
  await mkdir(to, { recursive: true, mode: 0o700 });
  return to;
}

/** A file of a run that has ended, by the path it had in its outbox: readOutboxFile, from takenBox. */
export const readHanded = async (log: string, path: string, limit: number) =>
  readOutboxFile(join(await takenBox(log), relative(outbox(log), path)), limit);

/**
 * A file the worker could have written, read without trusting it: never through a symlink, only
 * a regular file with no other link to it, at most `limit` bytes. Null when there is none.
 */
export async function readUntrusted(path: string, limit: number): Promise<Buffer | null> {
  const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const file = await open(path, flags).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    const why = error.code === "ELOOP" ? "is a symlink" : `can't be opened (${error.code})`;
    throw new Error(`${basename(path)} ${why}`);
  });
  if (!file) return null;
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(`${basename(path)} is not a regular file`);
    if (info.nlink !== 1) throw new Error(`${basename(path)} has other links to it`);
    if (info.size > limit) throw new Error(`${basename(path)} is over ${limit} bytes`);
    const upTo = (most: number) => file.read(Buffer.alloc(most + 1), 0, most + 1, 0);
    let { buffer, bytesRead } = await upTo(info.size);
    if (bytesRead > info.size) ({ buffer, bytesRead } = await upTo(limit)); // it has grown since
    if (bytesRead > limit) throw new Error(`${basename(path)} is over ${limit} bytes`);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
