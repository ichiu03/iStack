// Isolation for a local worker (the Claude Code adapter's): an engine-owned bare mirror of the repo,
// a private clone per run that shares no file with the mirror or the user's checkout, and one
// hardened fetch that brings the run's branch back into the mirror, where the engine checks it
// and pushes it. The engine never touches the user's checkout, and never runs git with the
// worker's config. See docs/architecture.md, "Runs".
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import type { Attempt, TicketKey } from "../api.ts";
import type { Apart, NameCheck } from "../private-names.ts";
import { claudeTemp, claudeTemps, outbox, RUN_TEMP_DIRS, runTemp } from "./claude-worker.ts";
import { checkPaths } from "./commit-paths.ts";
import { isFolder, moveAway, orNull, type Place, remove, removeAll, removeTemp } from "./delete.ts";
import { type LeftOut, onlyCase, Refused, sayable, sortOut, whyRefused } from "./left-out.ts";
import { findPackages, Tracked, takesAnyCase } from "./packages.ts";
import { findNewSecret, type Had, isSecretFile } from "./secrets.ts";
import type { Saved, SavePoint } from "./worker.ts";

/** Where the engine keeps its mirrors and its runs' clones, and where a repo's origin is. */
export interface IsolationPlaces {
  /** `<mirrorsDir>/<owner>/<name>.git`: one bare mirror per repo. */
  mirrorsDir: string;
  /** `<workDir>/<owner>/<name>/issue-<n>-<a>`: one clone per run (the attempt's `worktree`). */
  workDir: string;
  /** The runs' logs and what is beside each; `runs/` beside `workDir` when left out. */
  runsDir?: string;
  /** The repo's URL on GitHub; tests point it at a local repository. */
  remote?: (repo: string) => string;
  /** What of a push to a repo names another that may be private (private-names.ts). */
  apart?: Apart;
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

/** How a git command failed, by its `last` lines: Refused for what its own check of the objects refuses. */
function gitFailed(what: string, last: string): Error {
  const Failed = /fsck error/.test(last) ? Refused : Error;
  return new Failed(`git ${what} failed${last ? `: ${last}` : ""}`);
}

/** The most git may answer, in bytes. */
const MOST_SAID = 64 * 1024 * 1024;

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
      if (size <= MOST_SAID) return void out.push(chunk);
      reject(new Refused(`git ${what} answered over ${MOST_SAID} bytes`)); // as it would again
      kill();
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
      } else reject(Object.assign(gitFailed(what, last), { code }));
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

/** The same for who hasn't the mirror's turn yet: waits for it. */
export const mirrorNow = (...of: Parameters<typeof freshMirror>) =>
  serial(mirrorOf(of[0], of[1]), () => freshMirror(...of));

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

/** The check of what is made for a repo (Clone.apart), by the repos there are when it is asked. */
export const namesFor =
  ({ apart }: Pick<IsolationPlaces, "apart">, repo: string): NonNullable<Clone["apart"]> =>
  async () =>
    (await apart?.(repo)) ?? null;

/**
 * The same for a branch only the engine writes to: refused unless GitHub still has it at `from`, or, for null,
 * has none. `tip` must descend from there, so nothing is ever taken out of it.
 */
export async function pushFrom(
  mirror: string,
  tip: string,
  { branch, from }: { branch: string; from: string | null },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const safe = hardened(env);
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], safe);
  if (from && !(await isIn(g, from, tip))) throw new Error(`${tip} doesn't come after ${from}`);
  const lease = `--force-with-lease=refs/heads/${branch}:${from ?? ""}`;
  const push = ["push", "--quiet", "--no-verify", lease, "origin", `${tip}:refs/heads/${branch}`];
  await git(["-C", mirror, ...SAFE, ...CREDENTIALS, ...push], safe, 300_000);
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
  /** The default branch's commit its work may hold a merge of, for a run that settles a clash (bringBase). */
  merged?: string;
  /** The tree of its files as that merge was started: a run that leaves no more did nothing. */
  begun?: string;
  /** It started from the work an earlier run left, put back as it was (put-back.ts). */
  wentOn?: boolean;
  /** A hash of the ticket's text as that work, or this run, began (SavePoint). */
  ticket?: string;
  /** The check of what it may name in what is pushed (IsolationPlaces.apart); null when there is no other repo. */
  apart?: () => Promise<NameCheck | null>;
}

/**
 * Sets up a local run's isolation, the one function the Claude Code adapter calls for it: the
 * mirror refreshed, then a clone of its default branch over git's own transport (`--no-local`,
 * never the default local clone, which hardlinks objects), on the run's branch, with no remote. A
 * fix run's clone is of its PR's branch, as it is.
 * What is at its path already isn't touched, and fails it: makeRoom (unsaved.ts) comes first.
 * A clone that shares a file with anything (`find -links +1`) is refused. Then the run's temp
 * folder (runTemp), with a `pnpm` that runs the repo's pinned pnpm through npm. `at` is an earlier commit
 * of that branch to start from: where a run on another machine did; or saved work, whose own start it
 * takes when the branch still has it (stillThere). `own`: the run's branch is its ticket's, on GitHub already
 * with the small pull requests that landed (pieces.ts), so the clone is of that, while it is as iStack left it.
 */
export async function isolatedClone(
  places: IsolationPlaces,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  at?: string | SavePoint,
  own?: { landed: string | null },
): Promise<Clone> {
  const mirror = mirrorOf(places, attempt.repo);
  const url = (places.remote ?? github)(attempt.repo);
  const dir = attempt.worktree;
  const safe = hardened(env);
  await removeRunTemp(places, attempt); // what a crashed engine left; its copy's path is for makeRoom
  const { defaultBranch, baseBranch, from } = await serial(mirror, async () => {
    const defaultBranch = await refreshMirror(mirror, url, env);
    if (own?.landed) await asLeft(mirror, attempt.branch, own.landed, safe);
    const baseBranch = attempt.fix_pr || own ? attempt.branch : defaultBranch;
    const from = own?.landed === null ? defaultBranch : baseBranch; // its own may be gone
    await mkdir(dirname(dir), { recursive: true, mode: 0o700 });
    const clone = ["clone", "--quiet", "--no-local", "--single-branch", "-b", from];
    await git([...SAFE, ...clone, "--config", "core.hooksPath=/dev/null", mirror, dir], safe);
    // Wherever the branch is by now: the mirror has had this commit since the run began from it.
    if (from !== baseBranch) {
      await git(["-C", dir, ...SAFE, "fetch", "--quiet", "--no-tags", mirror, at as string], safe);
    }
    return { defaultBranch, baseBranch, from };
  });
  const g = (...args: string[]) => git(["-C", dir, ...SAFE, ...args], safe);
  if (from !== attempt.branch) await g("switch", "--quiet", "-c", attempt.branch);
  await g("remote", "remove", "origin");
  const start = typeof at === "object" ? await stillThere(g, at, attempt.fix_pr != null) : at;
  if (start) await g("reset", "--quiet", "--hard", `${start}^{commit}`);
  const base = (await g("rev-parse", "HEAD")).trim();
  const shared = await linkedFile(dir);
  if (shared) throw new Error(`its clone shares a file with another (${shared})`);
  const gitDir = join(dir, ".git");
  const { dev, ino } = await lstat(gitDir);
  const config = await readFile(join(gitDir, "config"), "utf8");
  const tmp = await makeTemp(attempt, dir, await gitIdentity(env));
  const apart = namesFor(places, attempt.repo);
  const made = { mirror, dir, gitDir, defaultBranch, baseBranch, base, apart };
  return { ...made, identity: { dev, ino }, config, tmp };
}

/** Throws when a ticket's own branch isn't at the commit iStack last put there. */
async function asLeft(mirror: string, branch: string, landed: string, env: NodeJS.ProcessEnv) {
  const ref = ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`];
  const now = (await git(["-C", mirror, ...SAFE, ...ref], env).catch(() => "")).trim();
  if (now === landed) return;
  const is = now ? `is at ${now}` : "is gone";
  throw new Error(`its branch ${branch} ${is} on GitHub, not at ${landed} where iStack left it`);
}

/**
 * The commit a run that goes on from saved work starts at: where that work began, however far the default
 * branch has come since. A pull request's branch must still be there, or at the work's own last commit, which
 * was pushed then. Undefined when it isn't, or has all of that work already: the run starts at the branch
 * as it is.
 */
async function stillThere(g: InMirror, { base, tip, commit }: SavePoint, fixes: boolean) {
  const head = (await g("rev-parse", "HEAD")).trim();
  if (await isIn(g, commit, head)) return undefined;
  if (fixes) return [base, tip].includes(head) ? head : undefined;
  return (await isIn(g, base, head)) ? base : undefined;
}

/** The default branch's AGENTS.md: the worker's rules, never a PR's own copy. */
export const defaultRules = (clone: Clone, env: NodeJS.ProcessEnv): Promise<string | null> => {
  const file = `refs/heads/${clone.defaultBranch}:AGENTS.md`;
  return git(["-C", clone.mirror, ...SAFE, "show", file], hardened(env)).catch(() => null);
};

/** The default branch's commit, as the mirror has it. */
export const defaultTip = async (
  clone: Pick<Clone, "mirror" | "defaultBranch">,
  env: NodeJS.ProcessEnv,
): Promise<string> =>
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
export const PACKAGE_FILE = /^(package\.(json5?|yaml)|pnpm-[^/]*|\.npmrc|\.pnpmfile\.[^/]*)$/i;

/**
 * Why the engine mustn't run pnpm, outside any sandbox, in a run's clone; null when it may.
 * An earlier worker wrote what its branch holds beyond the default one: a file pnpm reads, a link it would
 * write through or a `node_modules` of its own could make the engine run or overwrite anything. Work that is
 * put back in a clone (put-back.ts) is as little to be trusted, so it goes in after.
 */
export async function unsafeToInstall(clone: Clone, env: NodeJS.ProcessEnv) {
  const range = `refs/heads/${clone.defaultBranch}...${clone.base}`;
  const diff = ["diff", "--raw", "-z", "--no-renames", "--no-ext-diff", range];
  return unsafePackages(await git(["-C", clone.mirror, ...SAFE, ...diff], hardened(env)));
}

/**
 * What saved work changed since it began, as `git diff --raw -z` has it, but for what it took as it is from
 * the default branch, which it merges in.
 */
export async function changedBy(
  mirror: string,
  { base, merged, commit }: SavePoint,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const since = async (from: string) => {
    const diff = ["diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--no-ext-diff"];
    const raw = await git(["-C", mirror, ...SAFE, ...diff, from, commit], hardened(env));
    const fields = raw.split("\0");
    return new Map(
      fields.flatMap((what, i) => (i % 2 ? [] : [[fields[i + 1] ?? "", what] as const])),
    );
  };
  const theirs = merged ? await since(merged) : null;
  const its = [...(await since(base))].filter(([path]) => path && (theirs?.has(path) ?? true));
  return its.map(([path, what]) => `${what}\0${path}\0`).join("");
}

/** The same of a `git diff --raw -z` since the default branch, made by `whose` work. */
export function unsafePackages(raw: string, whose = "its PR"): string | null {
  const fields = raw.split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [, mode] = (fields[i] as string).split(" ");
    const path = fields[i + 1] as string;
    const parts = path.split("/");
    if (mode === "120000") return `${whose} adds a link, ${path}`;
    if (PACKAGE_FILE.test(parts.at(-1) ?? "") || /(^|\/)node_modules(\/|$)/i.test(path)) {
      return `${whose} changes ${path}`;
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
    find.stdout.setEncoding("utf8"); // a name may be cut in two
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

/** Leaves these out, for `git add` and `ls-files` after `-- .`. */
export const but = (paths: string[]) => paths.map((path) => `:(exclude,literal)${path}`);

/** The folders below `dir` that are repositories of their own, but for packages. */
export async function innerRepos(dir: string, tracked: Tracked): Promise<string[]> {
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
  if (!same) throw new Refused("its clone's .git was replaced");
  const config = await readOutboxFile(join(clone.gitDir, "config"), 64 * 1024).catch(() => null);
  if (config !== clone.config) throw new Refused("its clone's git config was changed");
  await checkGitFiles(clone.gitDir);
}

/** Refuses a clone's git folder with anything in it that points git elsewhere, or could hang it. */
export async function checkGitFiles(gitDir: string): Promise<void> {
  for (const name of NEVER_IN_CLONE_GIT) {
    if (await lstat(join(gitDir, name)).catch(() => null)) {
      throw new Refused(`its clone has .git/${name}`);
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
  if (odd) throw new Refused(`its clone's .git holds a link or special file (${odd})`);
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

/** The ref that keeps what a run handed in as small pull requests in the mirror (piece-take.ts). */
export const handedRef = ({ number, attempt }: TicketKey & { attempt: number }) =>
  `refs/istack/pieces/${number}-${attempt}`;

/** Deletes the ref of a run's saved work, or `ref`. */
export async function dropSavedRef(
  places: IsolationPlaces,
  run: TicketKey & { attempt: number },
  env: NodeJS.ProcessEnv,
  ref = savedRef(run),
): Promise<void> {
  const mirror = mirrorOf(places, run.repo);
  if (!(await lstat(join(mirror, "HEAD")).catch(orNull))) return;
  if (ref === savedRef(run)) await serial(mirror, () => unlockSaved(mirror, run));
  await unname(mirror, ref, env);
}

/**
 * Clears git's lock on the ref of a run's saved work, left there by a git that was cut off, as a power loss does. Only
 * the engine that has the run writes that ref, one git at a time (serial), so any lock on it is left over.
 */
const unlockSaved = (mirror: string, run: TicketKey & { attempt: number }) =>
  rm(join(mirror, `${savedRef(run)}.lock`), { force: true });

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

/** What git itself reads of the files it keeps, and so refuses when it can't: a line too long, a bad address. */
const GIT_READS = /(^|\/)\.git(attributes|modules)$/i;

/** Rules git reads for a folder's files as it lists them: a pipe there would keep it waiting. */
const RULES = /(^|\/)\.git(ignore|attributes)$/;

/** For `find`: what is no file, folder or link, such as a pipe. */
const SPECIAL = ["!", "-type", "f", "!", "-type", "d", "!", "-type", "l"];

/** Whether any rules git reads in a folder would keep it waiting, wherever they are. */
export const hasOddRules = async (dir: string): Promise<boolean> =>
  (await findAll(dir, ["-name", ".git*", ...SPECIAL])).some((path) => RULES.test(path));

/**
 * A commit on `tip` of the clone's files as they are, or `tip` when nothing is uncommitted. Made in
 * the quarantine, with an index there, so nothing in the clone's git folder is read and nothing in its
 * files runs; each file as it is, byte for byte, whatever .gitattributes says. Left out, each with why:
 * what a push would be refused for, any link, file with another link to it (it could be one the worker may
 * not read) or special file, and what there is no room for (sortOut); and what the repo ignores,
 * any `node_modules` it has no file in, and any repository inside the clone. Of a clash not settled yet, it
 * is a commit of the merge, but for one nobody went on with. Refused as a whole: a tip with a
 * submodule, which git would run in. `without` is for files left out by name.
 */
async function commitRest(
  { mirror, dir, base, merged, begun, apart }: Clone,
  attempt: Attempt,
  tip: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  without?: RegExp,
): Promise<{ commit: string; left: LeftOut[] }> {
  const own = { ...hardened(env), ...SAVER, GIT_INDEX_FILE: join(mirror, "saving.index") };
  const paths = [`--git-dir=${mirror}`, `--work-tree=${dir}`, "-c", "core.bare=false", ...SAFE];
  const g = async (...args: string[]) => (await git([...paths, ...args], own, timeoutMs)).trim();
  const files = async (...args: string[]) =>
    (await git([...paths, "ls-files", "-z", ...args], own, timeoutMs)).split("\0").filter(Boolean);
  // The names nobody tracks and the repo doesn't ignore, letter for letter, whatever the disk takes for one.
  const fresh = async () => {
    const list = [
      "-c",
      "core.ignorecase=false",
      "ls-files",
      "-z",
      "--others",
      "--exclude-standard",
    ];
    return new Set((await git([...paths, ...list, ...work], own, timeoutMs)).split("\0"));
  };
  if (!(await lstat(dir)).isDirectory()) throw new Refused("its clone was replaced");
  if (/^160000 /m.test(await g("ls-tree", "-r", tip)))
    throw new Refused("its branch has a submodule");
  await g("read-tree", tip);
  const tracked = new Tracked(await files(...IN_PACKAGES), await takesAnyCase(dir));
  const packages = [...findPackages(dir, tracked), "-prune"];
  const special = await findAll(dir, [...packages, "-o", ...SPECIAL]);
  if (special.some((path) => RULES.test(path))) throw new Refused("its ignore rules aren't a file");
  const inner = await innerRepos(dir, tracked);
  const work = ["--", ".", ...but([...(await findAll(dir, packages)), ...inner])];

  const changed = await files("--others", "--modified", "--exclude-standard", ...work);
  const renamed = await newCase(dir, await files("--cached"), packages);
  const old = new Set(renamed.map(({ was }) => was));
  const wanted = old.size ? await fresh() : old;
  const all = [
    ...changed.filter((path) => !old.has(path)),
    ...renamed.map(({ now }) => now).filter((path) => wanted.has(path)),
    ...special,
  ];
  const refused = all.filter((path) => without?.test(path));
  const looked = all.filter((path) => !without?.test(path));
  const used = (
    await g("rev-list", "--disk-usage", "--objects", ...ownCommits({ base, merged }, tip))
  ).trim();
  const room = Math.max(0, PUSH_LIMITS.bytes - Number(used));
  const bytes = (...args: string[]) => gitBytes(["-C", mirror, ...SAFE, ...args], hardened(env));
  const there = onGithub({ base, merged });
  const known = (path: string) =>
    heldAt(
      bytes,
      there.map((commit) => `${commit}:${path}`),
    );
  const read = (path: string) => readUntrusted(join(dir, path), room);
  const names = (await apart?.()) ?? null;
  const { take, gone, left } = await sortOut(dir, looked, { room, read, known, names });
  const index = async (input: string[], ...how: string[]) => {
    const raw = { ...own, GIT_ATTR_SOURCE: await g("hash-object", "-t", "tree", "/dev/null") };
    const args = [...paths, "-c", "core.ignorecase=false", "update-index", "-z", ...how, "--stdin"];
    await gitBytes(args, raw, timeoutMs, input.map((path) => `${path}\0`).join(""));
  };
  await index([...gone, ...old], "--force-remove");
  await index(take, "--add", "--replace");
  const said = async (some: string[], why: LeftOut["why"]) =>
    Promise.all(
      some.map(async (path): Promise<LeftOut> => {
        return { path: (await names?.(path)) ? null : sayable(path), why };
      }),
    );
  const out = [...left, ...(await said(refused, "rules")), ...(await said(inner, "folder"))];
  const tree = await g("write-tree");
  const none = [await g("rev-parse", `${tip}^{tree}`), ...(tip === base ? [begun] : [])];
  if (none.includes(tree)) return { commit: tip, left: out };
  const what = `Unfinished work of attempt ${attempt.attempt} on #${attempt.number}`;
  const onto = await parentsOf(g, tip, merged);
  // Of the run's start, so that the same work saved again is the same commit, and takes up no more room.
  const at = attempt.started_at;
  Object.assign(own, { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at });
  return { commit: await g("commit-tree", tree, ...onto, "-m", what), left: out };
}

/** The tracked files of `dir` whose names changed in case alone, where the disk still finds them by the old one. */
async function newCase(
  dir: string,
  tracked: string[],
  packages: string[],
): Promise<{ was: string; now: string }[]> {
  const git = ["-name", ".git", "-prune", "-o"];
  const listed = await findAll(dir, [...packages, "-o", ...git, "!", "-type", "d"]);
  const same = onlyCase(tracked, listed);
  const found = await Promise.all(
    same.map(({ was }) =>
      lstat(join(dir, was)).then(
        () => true,
        () => false,
      ),
    ),
  );
  return same.filter((_, i) => found[i]);
}

export type InMirror = (...args: string[]) => Promise<string>;

/** What `commit-tree` is told of the commit of a run's uncommitted work: it ends a merge still going. */
async function parentsOf(g: InMirror, tip: string, merged?: string): Promise<string[]> {
  const unmerged = merged !== undefined && !(await isIn(g, merged, tip));
  return [tip, ...(unmerged ? [merged] : [])].flatMap((one) => ["-p", one]);
}

/** Whether git has the commit `one` in the history of `other`. */
export const isIn = (g: InMirror, one: string, other: string) =>
  g("merge-base", "--is-ancestor", one, other).then(
    () => true,
    () => false,
  );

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
 * The run's last commit that passes all a push must, in the quarantine, and how many after it don't: what
 * those changed is then as good as uncommitted. Where it began, when none does.
 */
async function lastGood(apart: Clone, tip: string, env: NodeJS.ProcessEnv) {
  const { base, mirror } = apart;
  const refused = async (one: string) =>
    checkIncoming(apart, one, env).then(
      () => null,
      (error) => {
        if (!(error instanceof Refused)) throw error;
        return error.message;
      },
    );
  const why = tip === base ? null : await refused(tip);
  if (why === null) return { tip, left: [] };
  const list = ["rev-list", "--first-parent", "--reverse", tip, `^${base}`];
  const all = (await git(["-C", mirror, ...SAFE, ...list], hardened(env))).split("\n");
  const line = all.filter(Boolean);
  let [good, bad] = [0, line.length];
  while (bad - good > 1) {
    const middle = Math.floor((good + bad) / 2);
    if ((await refused(line[middle - 1] as string)) === null) good = middle;
    else bad = middle;
  }
  const commits = line.length - good;
  const left: LeftOut[] = commits ? [{ path: null, commits, why: whyRefused(why) }] : [];
  return { tip: line[good - 1] ?? base, left };
}

/** What is saved of a run: `commit` holds it all, `lost` says what went wrong. */
interface Kept {
  commit: string;
  /** Its own last commit; null when that isn't known, and then no run can go on from it. */
  tip: string | null;
  lost: string | null;
  left: LeftOut[];
}

/**
 * Names what is saved in the mirror, once it has passed. For a run that did nothing, null, unless it went on
 * from an earlier save: then that it is back where that began.
 */
async function keepSave(
  clone: Clone,
  apart: Clone,
  attempt: Attempt,
  { commit, tip, lost, left }: Kept,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<Saved | null> {
  const { base, wentOn } = clone;
  const none = commit === base;
  const more = { ...(left.length && { left }), ...(wentOn && { wentOn }) };
  if (none && !wentOn)
    return lost === null && !left.length ? null : { saved: null, lost, further: false, ...more };
  if (!none) await checkIncoming(apart, commit, env, Number(commit !== tip));
  await nameSave(clone, apart, attempt, commit, env, timeoutMs);
  const further = await isFurther(clone, attempt, env);
  return { saved: none ? null : commit, lost, further, ...pointOf(clone, commit, tip), ...more };
}

const pointOf = ({ base, merged, ticket }: Clone, commit: string, tip: string | null) =>
  tip === null
    ? {}
    : { point: { commit, tip, base, ...(merged && { merged }), ...(ticket && { ticket }) } };

/** Brings a commit from the quarantine into the mirror, as the run's saved work. */
async function nameSave(
  clone: Clone,
  apart: Clone,
  attempt: Attempt,
  commit: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<void> {
  await unlockSaved(clone.mirror, attempt);
  await bringIn(clone, apart, savedRef(attempt), commit, env, timeoutMs);
}

/** Brings a commit from the quarantine into the mirror, as `ref`. */
async function bringIn(
  clone: Clone,
  apart: Clone,
  ref: string,
  commit: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<void> {
  await git(["-C", apart.mirror, ...SAFE, "update-ref", ref, commit], hardened(env));
  // On the disk before it is said to be saved: the machine may stop at any time.
  const safely = ["-c", "core.fsync=committed"];
  const move = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", apart.mirror];
  const args = ["-C", clone.mirror, ...SAFE, ...safely, ...move, `+${ref}:${ref}`];
  await git(args, hardened(env), timeoutMs);
}

/** Puts a run's work in the quarantine by itself, for one whose clone doesn't have it, and answers its commit. */
export type Bring = (apart: Clone) => Promise<string>;

/**
 * Saves the work of a run that handed in no PR in the mirror (savedRef): its commits and, on top, what
 * it left uncommitted (commitRest), if they pass all a push must (checkIncoming), the secret scan
 * included. What doesn't is left out and named, and the rest is saved: a file, or its last commits, whose
 * changes are then uncommitted ones. When what is uncommitted can't be read safely, its commits alone. Null
 * when it did nothing. All of it is read and checked in a quarantine, so the mirror never holds what is
 * refused, and nothing leaves this machine. With `whole`, all of it is committed already, but for what
 * that says of the rest; its `bring` then gets it, when it isn't in the clone.
 * Only what is Refused is given up. When anything else goes wrong, a full disk say, it throws, or answers
 * `kept` when its commits are saved all the same: the clone is then still needed, for another go.
 */
export async function saveWork(
  clone: Clone,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
  whole?: { left: string | null; bring?: Bring },
): Promise<Saved | null> {
  const apart = await quarantine(clone, attempt, env);
  const keep = (kept: Kept) => keepSave(clone, apart, attempt, kept, env, timeoutMs);
  try {
    const made = await (whole?.bring?.(apart) ?? harvest(apart, attempt, env, timeoutMs));
    if (whole) return await keep({ commit: made, tip: null, lost: whole.left, left: [] });
    const { tip, left } = await lastGood(apart, made, env);
    const all = async (without?: RegExp) => {
      const rest = await commitRest(apart, attempt, tip, env, timeoutMs, without);
      return keep({ ...rest, tip, lost: null, left: [...left, ...rest.left] });
    };
    try {
      return await all().catch((error: Error) => {
        if (!/fsck error/.test(error.message)) throw error;
        return all(GIT_READS);
      });
    } catch (error) {
      const its = await keep({ commit: tip, tip, lost: (error as Error).message, left });
      return error instanceof Refused || !its ? its : { ...its, kept: true };
    }
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return { saved: null, lost: error.message, further: false };
  } finally {
    await remove(apart.mirror, { in: clone.mirror });
  }
}

/**
 * The same of the commits alone of a run that still works, which it may add to meanwhile: null when there are
 * none since `last`. Its git folder is checked again after they are read.
 */
export async function saveCommits(
  clone: Clone,
  attempt: Attempt,
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
  last = clone.base,
): Promise<Saved | null> {
  const apart = await quarantine(clone, attempt, env);
  try {
    const made = await harvest(apart, attempt, env, timeoutMs);
    if (made === last) return null;
    await checkCloneGit(clone);
    const { tip, left } = await lastGood(apart, made, env);
    if (tip === last || tip === clone.base) return null;
    return await keepSave(
      clone,
      apart,
      attempt,
      { commit: tip, tip, lost: null, left },
      env,
      timeoutMs,
    );
  } finally {
    await remove(apart.mirror, { in: clone.mirror });
  }
}

/**
 * Does `work` on a snapshot of the branch of a run that still works, in the quarantine: only the commit it answers,
 * with what that is made of, gets into the mirror, as `ref`. Null for none. `bring`: its work isn't in the clone.
 */
export async function takeApart(
  clone: Clone,
  attempt: Attempt,
  ref: string,
  work: (apart: Clone, made: string) => Promise<string | null>,
  env: NodeJS.ProcessEnv,
  timeoutMs = 120_000,
  bring?: Bring,
): Promise<void> {
  const apart = await quarantine(clone, attempt, env);
  try {
    const made = await (bring?.(apart) ?? harvest(apart, attempt, env, timeoutMs));
    if (!bring) await checkCloneGit(clone); // again: the agent works on
    const commit = await work(apart, made);
    if (commit) await bringIn(clone, apart, ref, commit, env, timeoutMs);
  } finally {
    await remove(apart.mirror, { in: clone.mirror });
  }
}

/**
 * Puts an earlier try's saved work in a run's clone, as the tag SAVED_TAG; nothing is checked out.
 * Answers whether the branch the run starts from, or the newest base it settles a clash with, has moved
 * on since that work began.
 */
export async function bringSaved(
  { mirror, dir, base, merged }: Clone,
  saved: TicketKey & { attempt: number },
  env: NodeJS.ProcessEnv,
): Promise<boolean> {
  const g = (...args: string[]) => git(["-C", dir, ...SAFE, ...args], hardened(env));
  const fetch = ["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", mirror];
  await g(...fetch, `${savedRef(saved)}:refs/tags/${SAVED_TAG}`);
  const has = (commit: string) => isIn(g, commit, `refs/tags/${SAVED_TAG}`);
  return !(await has(base)) || (merged !== undefined && !(await has(merged)));
}

/** A run asked for a PR, or for its fixes to be pushed, with no commit. */
export class NoCommits extends Refused {}

/** A run changed something in `.github/`, which is never pushed (refuseGithubFiles). */
export class GithubFiles extends Refused {
  readonly path: string;
  constructor(path: string) {
    super(
      `it changes ${path}. GitHub can run what is in .github as soon as it is pushed, before you have seen it, so nothing was pushed. Make that change yourself`,
    );
    this.path = path;
  }
}

/**
 * Checks the snapshot before it is pushed: at least one commit, descending from where the clone
 * started, no merges (a merge could bring in a whole other history) but the one of the newest base in a
 * run that settles a clash, within PUSH_LIMITS, and no secret or other repo's name in anything it pushes (scanObjects). What
 * a file held where the run started, or holds in that base, is on GitHub already, so it isn't the run's.
 * `own` of the commits are iStack's, on top.
 */
export async function checkIncoming(clone: Clone, tip: string, env: NodeJS.ProcessEnv, own = 0) {
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  const { base } = clone;
  const range = ownCommits(clone, tip);
  const commits = Number((await g("rev-list", "--count", ...range)).trim());
  if (commits === 0) throw new NoCommits("it asked for a PR but committed nothing");
  await g("merge-base", "--is-ancestor", clone.base, tip).catch(() => {
    throw new Refused(`its branch doesn't start from ${clone.baseBranch}`);
  });
  if (commits - own > PUSH_LIMITS.commits) {
    throw new Refused(`it made ${commits} commits, over ${PUSH_LIMITS.commits}`);
  }
  const bytes = Number((await g("rev-list", "--disk-usage", "--objects", ...range)).trim());
  if (bytes > PUSH_LIMITS.bytes)
    throw new Refused(`its commits add ${bytes} bytes, over ${PUSH_LIMITS.bytes}`);
  await checkMerges(clone, range, env);
  await countPaths(clone.mirror, base, range, env); // first: what follows lists every path
  await refuseGithubFiles(clone.mirror, range, env);
  const secret = await scanObjects(clone.mirror, range, env, onGithub(clone));
  if (secret) throw new Refused(`its commits hold what looks like a secret: ${secret}`);
  const named = await namedIn(clone, range, env);
  if (named) throw new Refused(`its commits name ${named}`);
}

/** Where the commits of a range name another repo that may be private, in the guard's words; null for nowhere. */
async function namedIn(clone: Clone, range: string[], env: NodeJS.ProcessEnv) {
  const check = await clone.apart?.();
  return check ? scanObjects(clone.mirror, range, env, onGithub(clone), check) : null;
}

/**
 * Looks once more, just before a push for a ticket's own branch, whether what it adds to `landed`, which GitHub has,
 * names another repo that may be private: there may be one more than when the run handed it in. Throws, saying so.
 */
export async function refuseNamed(
  places: IsolationPlaces,
  { repo, landed }: { repo: string; landed: string },
  tip: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const check = await places.apart?.(repo);
  if (!check) return;
  const range = [tip, `^${landed}`];
  const named = await scanObjects(mirrorOf(places, repo), range, env, landed, check);
  if (named) throw new Error(`its commits name ${named}, so nothing was pushed`);
}

/**
 * The commits a run's files are compared with, each one GitHub has: the one it started from, which isolatedClone
 * takes from a branch as GitHub has it and never from saved work, and the newest base when it merges that in.
 */
const onGithub = ({ base, merged }: Pick<Clone, "base" | "merged">): string[] =>
  merged ? [base, merged] : [base];

/** For git, the commits up to `tip` that are the run's: none that its base has, or the one it merges in. */
export const ownCommits = (
  { base, merged }: Pick<Clone, "base" | "merged">,
  tip: string,
): string[] => [...[tip, `^${base}`], ...(merged ? [`^${merged}`] : [])];

/** Refuses any merge in the range but one of the newest base, on top of the run's own commits. */
async function checkMerges({ mirror, merged }: Clone, range: string[], env: NodeJS.ProcessEnv) {
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const [merge, ...more] = (await g("rev-list", "--merges", "--parents", ...range))
    .split("\n")
    .filter(Boolean);
  if (!merge) return;
  const [, , ...others] = merge.split(" ");
  const ours = !more.length && merged !== undefined && others.join(" ") === merged;
  if (!ours) throw new Refused("its branch has a merge");
}

/**
 * How git lists what a merge in the range changed (checkMerges lets one through): what differs from what
 * git would have made of it by itself, so all that was done by hand. By default it lists nothing.
 */
const byHand = (range: readonly string[]) =>
  range.length > 2 ? ["--diff-merges=remerge", ...range] : range;

/** Refuses commits that change more paths than git can be asked to list (checkPaths). */
async function countPaths(mirror: string, base: string, range: string[], env: NodeJS.ProcessEnv) {
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  const start = await g("rev-parse", "--verify", `${base}^{tree}`);
  // One line from `base` (checkMerges), so in this order each one's parent is before it.
  const each = ["rev-list", "--reverse", "--topo-order", "--no-commit-header", "--format=%T"];
  const trees = `${start}${await g(...each, ...range)}`.split("\n").filter(Boolean);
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
async function refuseGithubFiles(mirror: string, range: string[], env: NodeJS.ProcessEnv) {
  const log = ["log", "-z", "--format=", "--name-only", "--no-renames", "--full-history"];
  const args = ["-C", mirror, ...SAFE, ...log, ...byHand(range), "--", ":(top,icase).github"];
  const [path] = (await git(args, hardened(env))).split("\0");
  if (!path) return;
  throw new GithubFiles(path);
}

/** What is wrong with a text, or null; `had` is the same file as it is on GitHub already, null for none. */
type Find = (text: string, had: Had) => string | null | Promise<string | null>;

/**
 * The first secret in what `range` would push, or whatever else `find` finds, or null: every file name any of its commits
 * touches (isSecretFile), every folder name, and every object it adds, read whole as bytes (not a diff, so a token
 * added in one commit and removed in the next still counts; commits with their messages). What a file
 * holds in `known` too, one or more commits GitHub has, isn't the range's: any change writes a file anew.
 */
export async function scanObjects(
  mirror: string,
  range: string[],
  env: NodeJS.ProcessEnv,
  known: string | readonly string[] = [],
  find: Find = findNewSecret,
) {
  const g = (...args: string[]) => gitBytes(["-C", mirror, ...SAFE, ...args], hardened(env));
  const log = ["log", "-z", "--format=", "--name-only", "--no-renames", ...byHand(range)];
  const names = await g(...log);
  const paths = names.toString("utf8").split("\0");
  const file = paths.find(isSecretFile);
  if (file) return `a credentials file, ${file}`;
  // Trees aren't scanned: their names are here. `-t` for folders, which an empty one needs.
  const folders = await g(...log, "-t");
  const named = await find(folders.toString("utf8").replaceAll("\0", "\n"), null);
  if (named) return `${named} in a file name`;
  // One object a line, with the path it was found at (cut at a newline in it), for the reason.
  const listed = (await g("rev-list", "--objects", ...range)).toString("utf8").split("\n");
  const found = listed.filter(Boolean).map((line) => /^(\S+) ?(.*)$/.exec(line) ?? ["", "", ""]);
  const input = `${found.map(([, sha]) => sha).join("\n")}\n`;
  const batch = ["-C", mirror, ...SAFE, "cat-file", "--batch"];
  const commits = { range, known: [known].flat() };
  const places = placesIn(g, commits, new Set(found.map(([, sha = ""]) => sha)));
  let n = 0;
  for (const { type, body } of objects(await gitBytes(batch, hardened(env), 120_000, input))) {
    const [, id = "", path] = found[n] ?? [];
    const secret = await secretOf({ places, find }, { type, body, id, path });
    if (secret) return secret;
    n += 1;
  }
  return null;
}

type BytesInMirror = (...args: string[]) => Promise<Buffer>;

/** The files that moved between two commits or trees: their old names, by the new. */
export async function movedIn(
  g: BytesInMirror,
  from: string,
  to: string,
): Promise<Map<string, string>> {
  const how = ["-r", "-z", "-M", "--diff-filter=R", "--name-status"];
  const parts = (await g("diff-tree", ...how, from, to)).toString("utf8").split("\0");
  const moved = new Map<string, string>();
  for (let i = 0; i + 2 < parts.length; i += 3) moved.set(parts[i + 2] ?? "", parts[i + 1] ?? "");
  return moved;
}

/** What each of these files, `<commit>:<path>`, holds; one that isn't there is left out. */
async function heldAt(g: BytesInMirror, files: string[]): Promise<string[]> {
  const show = (file: string) => g("cat-file", "blob", file).catch(() => null);
  const held = await Promise.all(files.map(show));
  return held.flatMap((body) => (body ? [body.toString("latin1")] : []));
}

/** The files of each commit of the range that hold one of `blobs`, by that blob, and the commit's place in it. */
async function filesWith(g: BytesInMirror, commits: string[], blobs: ReadonlySet<string>) {
  const all = new Map<string, { at: number; file: string }[]>();
  for (const [at, commit] of commits.entries()) {
    const listed = (await g("ls-tree", "-r", "-z", commit)).toString("utf8").split("\0");
    for (const line of listed) {
      const tab = line.indexOf("\t");
      const blob = line.slice(line.lastIndexOf(" ", tab) + 1, tab);
      if (!blobs.has(blob)) continue;
      const its = all.get(blob) ?? [];
      all.set(blob, its);
      its.push({ at, file: line.slice(tab + 1) });
    }
  }
  return all;
}

/** What `make` answers for a key, asked for once. */
function once<K, V>(make: (key: K) => V): (key: K) => V {
  const made = new Map<K, V>();
  return (key) => {
    const value = made.get(key) ?? make(key);
    made.set(key, value);
    return value;
  };
}

type Places = (blob: string) => AsyncGenerator<{ file: string; had: string[] }>;

/**
 * Finds every file whose content is one of `blobs`, in each commit of the range that has it, with what it held at
 * the commits `known`: one that had moved by then is there under its old name. Told for each commit, as a file moved
 * in one is a copy in the next that puts the old one back, but only once for the same file and old names. Each
 * commit's files and moves are asked of git once, and only when a blob is asked for.
 */
function placesIn(
  g: BytesInMirror,
  { range, known }: { range: string[]; known: readonly string[] },
  blobs: ReadonlySet<string>,
): Places {
  const listed = once(async (_: null) => {
    const commits = (await g("rev-list", ...range)).toString("utf8").split("\n").filter(Boolean);
    return { commits, files: await filesWith(g, commits, blobs) };
  });
  const moves = once((commit: string) => Promise.all(known.map((at) => movedIn(g, at, commit))));
  const held = once((file: string) => heldAt(g, [file]));
  return async function* (blob) {
    if (!known.length) return;
    const { commits, files } = await listed(null);
    const told = new Set<string>();
    for (const { at, file } of files.get(blob) ?? []) {
      const moved = await moves(commits[at] ?? "");
      const old = known.map((commit, i) => `${commit}:${moved[i]?.get(file) ?? file}`);
      const key = [file, ...old].join("\0");
      if (told.has(key)) continue;
      told.add(key);
      yield { file, had: (await Promise.all(old.map(held))).flat() };
    }
  };
}

/**
 * The first secret, or what `find` finds, in an object of the range and where it is, but for one that its file holds at one of
 * the commits `known` too. Git lists a file's content once, however many paths have it, so it is old only where
 * each of them had it.
 */
async function secretOf(
  { places, find }: { places: Places; find: Find },
  { type, body, id, path }: { type: string; body: string; id: string; path: string | undefined },
): Promise<string | null> {
  const first = type === "tree" ? null : await find(body, null);
  if (first === null) return null;
  if (type !== "blob") return `${first} in a ${type} message`;
  let compared = false;
  for await (const { file, had } of places(id)) {
    const secret = await find(body, had);
    if (secret) return `${secret} in ${file}`;
    compared = true;
  }
  return compared ? null : `${first} in ${path}`;
}

/** How a merge that an agent settles shows both sides: with what was there before them. */
export const MERGE_STYLE = ["-c", "merge.conflictStyle=diff3"];

/** How a merge left a file it couldn't settle and put no markers in: which side's version is there. */
export type Left = "deleted there" | "deleted here" | "no text" | "moved";

/** A file a merge can't settle by itself, with `left` when it has none of git's markers. */
export interface Unsettled {
  file: string;
  left?: Left;
}

/** Each file of a commit or tree, as git's name for its content and kind. */
export async function filesOf(mirror: string, tree: string, env: NodeJS.ProcessEnv) {
  const list = ["-C", mirror, ...SAFE, "ls-tree", "-r", "-z", tree];
  const lines = (await gitBytes(list, hardened(env))).toString("utf8").split("\0").filter(Boolean);
  return new Map(
    lines.map((line) => {
      const tab = line.indexOf("\t");
      return [line.slice(tab + 1), line.slice(0, tab)] as const;
    }),
  );
}

/**
 * Whether git put its markers in a file, by the names the merge gave its sides. Where both sides moved one
 * file, each to another place, the versions git says the merge had hold them already.
 */
async function isMarked(g: BytesInMirror, blob: string, commit: string): Promise<boolean> {
  const text = (await g("cat-file", "blob", blob)).toString("latin1");
  return ["<+ HEAD", `>+ ${commit}`].every((side) =>
    new RegExp(`^${side}(?::.*)?\\r?$`, "m").test(text),
  );
}

/** By the versions the merge had: 1 is from before both, 2 the PR's and 3 the base's. */
function leftBy(stages: Map<string, string>, is: string | undefined): Left | undefined {
  const [ours, theirs] = [stages.get("2"), stages.get("3")];
  if (is !== undefined && is !== ours && is !== theirs) return undefined; // it has markers
  if (ours && theirs) return "no text";
  if (!stages.has("1") || (!ours && !theirs)) return "moved";
  return ours ? "deleted there" : "deleted here";
}

/**
 * What `merge-tree` says of a merge of `commit` into `head`. It names the sides, and so a file it has to put
 * under another name ("thing~HEAD", when one side made a folder of `thing`), by what it is asked for. So
 * it is asked for HEAD, as the clone's own merge is, in a git folder that has nothing of its own but that.
 */
async function mergedAt(mirror: string, head: string, commit: string, env: NodeJS.ProcessEnv) {
  const apart = await mkdtemp(join(tmpdir(), "istack-merge-"));
  try {
    await writeFile(join(apart, "HEAD"), `${head}\n`);
    // From stdin, a clash is an answer; as arguments, it would be a failure like any other.
    const ask = [...SAFE, ...MERGE_STYLE, "merge-tree", "--stdin", "--no-messages"];
    const at = { GIT_DIR: apart, GIT_COMMON_DIR: resolve(mirror) };
    // The repo's own .gitattributes hold, as in a clone.
    const own = { ...hardened(env), ...at, GIT_ATTR_SOURCE: head };
    return await gitBytes(ask, own, 120_000, `HEAD ${commit}\n`);
  } finally {
    await removeTemp(apart);
  }
}

/** What it leaves: the tree of its files, and git's lines of what clashes, `<mode> <id> <stage>`, a tab and the path. */
export async function leftByMerge(...of: Parameters<typeof mergedAt>) {
  const [clean, tree = "", ...rest] = (await mergedAt(...of)).toString("utf8").split("\0");
  return { tree, clashing: clean === "0" ? rest.slice(0, rest.indexOf("")) : [] };
}

/**
 * What a merge of `commit` into `head`, both in the mirror, can't settle by itself: no files when it can.
 * Nothing is checked out and no ref moves. `tree` is what it leaves, as the clone's own merge does.
 */
export async function tryMerge(
  mirror: string,
  head: string,
  commit: string,
  env: NodeJS.ProcessEnv,
): Promise<{ tree: string; files: Unsettled[] }> {
  const { tree, clashing } = await leftByMerge(mirror, head, commit, env);
  if (!clashing.length) return { tree, files: [] };
  const all = new Map<string, Map<string, string>>();
  for (const line of clashing) {
    const [, mode, name, stage = "", file = ""] = /^(\d+) (\w+) (\d)\t([\s\S]*)$/.exec(line) ?? [];
    all.set(file, (all.get(file) ?? new Map()).set(stage, `${mode} ${name}`));
  }
  const there = await filesOf(mirror, tree, env);
  const g = (...args: string[]) => gitBytes(["-C", mirror, ...SAFE, ...args], hardened(env));
  const leftOf = async (stages: Map<string, string>, is = "") => {
    const [mode, type, name] = is.split(" ");
    const left = leftBy(stages, name && `${mode} ${name}`);
    const marked = left && name && type === "blob" && (await isMarked(g, name, commit));
    return marked ? undefined : left;
  };
  const files: Unsettled[] = [];
  for (const [file, stages] of all) {
    const left = await leftOf(stages, there.get(file));
    files.push(left ? { file, left } : { file });
  }
  return { tree, files };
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
 * anything, since the commit descends from there (checkIncoming). The last look for another repo's name
 * is here, so that nothing put on top since the other checks is missed.
 */
export async function pushIncoming(
  clone: Clone,
  attempt: Attempt,
  tip: string,
  env: NodeJS.ProcessEnv,
) {
  const named = await namedIn(clone, ownCommits(clone, tip), env);
  if (named) throw new Error(`its commits name ${named}, so nothing was pushed`);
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

/** The folder of runs' logs, briefs, outboxes and temp folders. */
export const runsDirOf = ({ workDir, runsDir }: Pick<IsolationPlaces, "workDir" | "runsDir">) =>
  runsDir ?? join(dirname(workDir), "runs");

/** Where Claude Code's temp folder of a run or a try is (claudeTemp). */
export const CLAUDE_TEMP: Place = {
  get in() {
    return claudeTemps();
  },
  named: /^ist-[0-9a-f]{8}$/,
};

/** Removes a run's temp folders: its own and Claude Code's. */
export async function removeRunTemp(
  places: Pick<IsolationPlaces, "workDir" | "runsDir">,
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

/** When a file was last written; null for none. */
export const writtenAt = (path: string): Promise<number | null> =>
  lstat(path).then(
    ({ mtimeMs }) => mtimeMs,
    () => null,
  );

/** The same of a file of a run that has ended, by the path it had in its outbox. */
export const handedAt = async (log: string, path: string) =>
  writtenAt(join(await takenBox(log), relative(outbox(log), path)));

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
