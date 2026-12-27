// Adds packages to a run's clone while its agent works in it, whose own sandbox can't on a Mac: pnpm's file locks
// are shut there (docs/architecture.md, "New packages"). pnpm does it to a copy of the tree, behind the lock of
// registry-lock.ts, since the clone's settings may have it run anything. Only once all of it is there are
// the folders of packages, package.json and the lockfile put in the clone, together. So whatever ends it before
// that, the clone is as it was.
//
// The agent's programs run meanwhile, and may put a link anywhere in the clone. So what copies from it and what
// puts something in it are programs behind the lock too, which such a link leads nowhere.
import { existsSync } from "node:fs";
import { lstat, mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readUntrusted } from "../conductor/isolation.ts";
import { type Limits, lockfileRefusal, runIn } from "../conductor/preinstall.ts";
import { endLeft } from "./left.ts";
import {
  foldersOf,
  MOST,
  MOST_LOCKFILE,
  makeOwn,
  pnpmApart,
  take,
  usesElectron,
} from "./packages.ts";
import { behindRegistryLock } from "./registry-lock.ts";

/** What an agent asks for: packages by name, each with a version, range or tag of the registry's or none. */
export interface Wanted {
  add: string[];
  dev: boolean;
  /** The folder of the package.json they go in, in the clone; "" for its own. */
  in: string;
}

/** Why packages weren't added, in plain words for the agent; the clone is as it was. */
export class NotAdded extends Error {}

/** It was ended while all was being put in the clone, and couldn't take that back: the clone isn't as it was. */
export class HalfAdded extends Error {}

/** What pnpm had run is still there, so what it wrote can't be trusted, nor another ask begun. */
export class StillRuns extends Error {}

/** The most packages one ask may name. */
const MOST_NAMES = 20;
/** A name as the registry has them, and what may follow its "@": nothing pnpm takes for an address, a file, a folder (".." is one) or an option. */
const NAME = /^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/i;
const VERSION = /^[\w*^~<>=][\w.*^~<>=| +-]{0,99}$/;
const TARBALL = /\.(tgz|tar|tar\.gz)$/i;
const FOLDER = /^[\w@+][\w@+. -]*$/;

function isPackage(one: unknown): one is string {
  if (typeof one !== "string" || one.length > 214 || TARBALL.test(one)) return false;
  const at = one.indexOf("@", 1);
  return at < 0 ? NAME.test(one) : NAME.test(one.slice(0, at)) && VERSION.test(one.slice(at + 1));
}

const isFolderOf = (path: string) =>
  path === "" ||
  path.split("/").every((one) => FOLDER.test(one) && one.toLowerCase() !== "node_modules");

/** What `asked`, which an agent wrote, asks for; throws why it can't be had. */
export function wanted(asked: unknown): Wanted {
  const { add, dev, in: folder } = (asked ?? {}) as Partial<Record<keyof Wanted, unknown>>;
  if (!Array.isArray(add) || !add.length || typeof dev !== "boolean" || typeof folder !== "string")
    throw new NotAdded("that isn't an ask for a package");
  if (add.length > MOST_NAMES) throw new NotAdded(`one ask may name ${MOST_NAMES} at most`);
  const odd = add.find((one) => !isPackage(one));
  if (odd !== undefined)
    throw new NotAdded(
      `${JSON.stringify(odd).slice(0, 200)} isn't a package of the npm registry, by its name alone or as <name>@<version or range>. Nothing from git, a file or another address can be added`,
    );
  if (!isFolderOf(folder))
    throw new NotAdded(`${JSON.stringify(folder).slice(0, 200)} isn't a folder of the clone`);
  return { add, dev, in: folder };
}

export interface AddPlaces {
  /** The clone, and the temp folder of its run (makeTemp), by the real paths they had before its agent started. */
  dir: string;
  tmp: string;
  /** A folder of the engine's, where nothing is yet, that the agent can't change. */
  at: string;
  /** The settings no agent wrote, as they may be; null for none. The clone's may not loosen how old a version must be. */
  settings: (string | null)[];
}

/** Where pnpm takes its settings from: seen with pnpm 12.29.0, which heeds neither .npmrc nor package.json for these. */
export const SETTINGS = "pnpm-workspace.yaml";

/**
 * Whether the settings `now` may say something else of how old a version must be than the ones no agent wrote. Read as
 * text, not as YAML, which has many ways to say a thing or to unsay it: where any of them speaks of that age, or has a
 * backslash, by which YAML spells a name so that it reads as another, nothing but the very same text will do.
 */
export function mayLoosen(now: string | null, theirs: (string | null)[]): boolean {
  const speaks = [now, ...theirs].some((one) => /release-?age|\\/i.test(one ?? ""));
  return speaks && !theirs.includes(now);
}

/** For both programs below: opens what is a file and nothing else, as a pipe put in its place would hold them for ever. */
const OPENED = `const fs = require("node:fs");
function opened(path) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const file = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  if (fs.fstatSync(file).isFile()) return file;
  fs.closeSync(file);
}
`;

/**
 * Copies each of these folders that is there: the first without its git folder and its packages. Links are made
 * again as they are, and anything that is no file, folder or link is left out.
 */
const COPY = `${OPENED}const { join } = require("node:path");
const [tree, ...more] = JSON.parse(process.argv[1]);
const isOwn = (from, name) => name.toLowerCase() !== "node_modules" && !(from === tree[0] && name === ".git");
const room = Buffer.alloc(1024 * 1024);
function copyFile(from, to) {
  const file = opened(from);
  if (file === undefined) return;
  const own = fs.openSync(to, "wx", fs.fstatSync(file).mode);
  for (let size; (size = fs.readSync(file, room)); ) fs.writeFileSync(own, room.subarray(0, size));
  for (const one of [file, own]) fs.closeSync(one);
}
function copy(from, to, takes) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  for (const one of fs.readdirSync(from, { withFileTypes: true })) {
    if (!takes(from, one.name)) continue;
    const [its, own] = [join(from, one.name), join(to, one.name)];
    if (one.isDirectory()) copy(its, own, takes);
    else if (one.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(its), own);
    else if (one.isFile()) copyFile(its, own);
  }
}
try {
  copy(...tree, isOwn);
  for (const [from, to] of more)
    if (fs.lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) copy(from, to, () => true);
} catch (error) {
  console.error("Error: " + error.message);
  process.exitCode = 1;
}`;

/**
 * Puts what was made in the clone: the folders of packages, then the files, each of which must still be as it was
 * when it was copied. Undoes what it did when it can't go on, and says "Half" when it can't do that. pnpm keeps where its packages are in a file
 * among them, and by which settings, and would install again before each script if that said another place, or the strictness
 * that only `add` below asks for.
 */
const PUT = `${OPENED}const { dirname, join } = require("node:path");
const { dir, tree, ready, was, folders, files } = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const kind = (path) => fs.lstatSync(path, { throwIfNoEntry: false });
const undo = [];
const real = (path) => { try { return fs.realpathSync(path); } catch { return null; } };
const inPlace = (path) => { if (real(path) !== path) throw new Error("the clone's folders were changed meanwhile"); };
function text(path) {
  const is = kind(path);
  const file = is?.isFile() ? opened(path) : undefined;
  if (file === undefined) return is ? undefined : null;
  try { return fs.readFileSync(file, "utf8"); } finally { fs.closeSync(file); }
}
function same() {
  for (const { path, was } of files) {
    inPlace(dirname(join(dir, path)));
    if (text(join(dir, path)) !== was) throw new Error(path + " was changed while the package was being added: ask again");
  }
}
function move(from, to) {
  fs.mkdirSync(dirname(to), { recursive: true });
  try { fs.renameSync(from, to); } catch (error) {
    if (error.code !== "EXDEV") throw error;
    // Some versions of node can't copy a link itself when where it leads isn't there to see.
    if (kind(from).isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(from), to);
      return fs.unlinkSync(from);
    }
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true });
  }
}
const swap = (from, to) => { move(from, to); undo.unshift(() => move(to, from)); };
const said = (path) => JSON.stringify(path).slice(1, -1);
const [, strict] = /^["']?minimumReleaseAgeStrict["']?:\\s*(true|false)\\b/m.exec(text(join(dir, "pnpm-workspace.yaml")) ?? "") ?? [];
try {
  const packages = join(ready, "node_modules");
  for (const name of fs.readdirSync(packages)) {
    const state = join(packages, name);
    if (!name.startsWith(".pnpm-workspace-state") || !kind(state).isFile()) continue;
    const kept = JSON.parse(fs.readFileSync(state, "utf8"));
    if (kept.settings) kept.settings.minimumReleaseAgeStrict = strict && strict === "true"; // left out when it says nothing
    fs.writeFileSync(state, JSON.stringify(kept, null, 2).replaceAll(said(tree), () => said(dir)));
  }
  inPlace(dir);
  same();
  fs.writeFileSync(join(was, ".begun"), "");
  for (const folder of folders) {
    const [from, at, old] = [ready, dir, was].map((one) => join(one, folder, "node_modules"));
    inPlace(dirname(at));
    if (kind(at)) swap(at, old);
    swap(from, at);
  }
  const all = files.map((file, i) => ({ ...file, to: join(dir, file.path), partial: join(dir, "node_modules", ".istack-" + i) }));
  for (const { partial, now } of all) {
    fs.writeFileSync(partial, now, { flag: "wx" });
    undo.unshift(() => fs.rmSync(partial, { force: true }));
  }
  same();
  for (const { to, partial, was } of all) {
    fs.renameSync(partial, to);
    undo.unshift(() => {
      if (was === null) return fs.rmSync(to);
      fs.writeFileSync(partial, was, { flag: "wx" });
      fs.renameSync(partial, to);
    });
  }
} catch (error) {
  let said = "Error: ";
  for (const back of undo) try { back(); } catch { said = "Half: "; }
  console.error(said + error.message);
  process.exitCode = 1;
}`;

/** pnpm's codes for what an agent can do something about, and the registry's answers, in plain words. */
const WHY: [RegExp, string][] = [
  [/NO_MATURE_MATCHING_VERSION|MINIMUM_RELEASE_AGE/i, "that version is too new to be let in yet"],
  [/ERR_PNPM_NO_MATCHING_VERSION/, "the npm registry has no such version of it"],
  [/\b404\b|ERR_PNPM_FETCH_404/, "the npm registry has no package of that name"],
  [
    /ENOTFOUND|ECONN|EAI_AGAIN|ETIMEDOUT|error sending request|socket hang up|tunnel|ERR_PNPM_META_FETCH_FAIL/i,
    "the npm registry couldn't be reached. Ask again in a few minutes",
  ],
];

/** The same for what pnpm ended with, its own words after. */
function whyNot(error: Error): NotAdded {
  const said = typeof error.cause === "string" ? error.cause : "";
  const why = WHY.find(([sign]) => sign.test(said))?.[1];
  const words = said.split("\n").map((line) => line.replace(/^[\s×│├╰─▶]+/u, "").trim());
  const last = words.filter((line) => /ERR_|Failed|No matching|rror/.test(line)).slice(0, 3);
  const own = last.length ? ` pnpm said: ${last.join(" ").slice(0, 500)}` : "";
  return new NotAdded(`${why ?? error.message}.${own}`);
}

/** The file at `path` in the copy, as text; null for none, and in a folder that is a link. */
async function fileOf(tree: string, folder: string, name: string): Promise<string | null> {
  const dir = join(tree, folder);
  if ((await realpath(dir).catch(() => "")) !== dir) return null;
  return (await readUntrusted(join(dir, name), MOST_LOCKFILE))?.toString("utf8") ?? null;
}

const LOCKFILE = "pnpm-lock.yaml";
/** What another program locks its packages in: pnpm would go by none of them. */
const OTHERS = ["package-lock.json", "yarn.lock", "bun.lock", "bun.lockb"];

/** The files pnpm changes, as they are in the copy. */
async function filesOf(tree: string, folder: string) {
  const names = [[folder, "package.json"] as const, ["", LOCKFILE] as const];
  const all = [...names, ["", SETTINGS] as const];
  return Promise.all(
    all.map(async ([at, name]) => ({ path: join(at, name), text: await fileOf(tree, at, name) })),
  );
}

/** Throws why pnpm has nothing to add to in the copy. */
async function checkCopy(tree: string, folder: string, [json, lock]: { text: string | null }[]) {
  if (json?.text == null)
    throw new NotAdded(`there is no package.json in ${folder || "the clone's first folder"}`);
  if (lock?.text != null) return;
  for (const name of OTHERS)
    if (await lstat(join(tree, name)).catch(() => null))
      throw new NotAdded(`this repo has a ${name}, and iStack adds packages with pnpm alone`);
}

/** A file pnpm changed: its path in the clone, and its text before (null for none) and now. */
interface Changed {
  path: string;
  was: string | null;
  now: string;
}

/** What the new package.json has of each package that was asked for, and what the agent is to commit. */
function added(json: string, { add }: Wanted, files: Changed[]): string {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(json);
  const all = { ...devDependencies, ...dependencies } as Record<string, unknown>;
  const names = add.map((one) => one.replace(/(?<=.)@.*$/, ""));
  const each = names.map((name) => `${name} (${String(all[name] ?? "?").slice(0, 100)})`);
  const paths = files.map(({ path }) => path).join(", ");
  const commit = paths && ` Changed: ${paths}. Commit that with the work that needs it.`;
  return `Added ${each.join(", ")}, ready to import. No install script of a package was run.${commit}`;
}

/** One go at it: where, what for, and what ends it. */
interface Go extends AddPlaces {
  ask: Wanted;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
  limits: Limits;
  /** The copy of the tree, and what pnpm keeps. */
  tree: string;
  own: string;
}

const lockOf = ({ env }: Go) => ({ env: { ...process.env, PATH: env.PATH } });

/** Copies the clone, and what its packages were made from, so that those needn't be got again. */
function copy(go: Go): Promise<void> {
  const { dir, tmp, at, tree, own, env, signal, limits } = go;
  const again = ["pnpm-store", "electron"].map((name) => [join(tmp, name), join(own, name)]);
  const copies = JSON.stringify([[dir, tree], ...again]);
  const lock = { ...lockOf(go), own: [tree, own], fixed: [dir, tmp] };
  return behindRegistryLock(lock, ({ wrap, env: way }) => {
    const vars = { PATH: env.PATH, HOME: own, ...way };
    return runIn(at, wrap(["node", "-e", COPY, copies]), vars, signal, limits);
  });
}

/** Has pnpm add them in the copy, with nothing of it still running after. Answers what to say of Electron. */
async function add(go: Go, electron: Awaited<ReturnType<typeof makeOwn>>): Promise<string> {
  const { tmp, at, tree, own, ask, env, signal, limits } = go;
  const how = ["--ignore-scripts", "--ignore-pnpmfile", "--ignore-workspace-root-check"];
  // Else it takes a version that is too new, and writes itself an exception to its own rule.
  how.push("--config.minimum-release-age-strict=true");
  const words = ["add", ...how, ...(ask.dev ? ["--save-dev"] : []), ...ask.add];
  // Some versions of pnpm say what went wrong on stdout.
  const command = (pnpm: string) => ["/bin/sh", "-c", 'exec "$@" >&2', "sh", pnpm, ...words];
  const mark = join(at, "mark");
  const doing = { command, cwd: join(tree, ask.in), dir: tree, own, mark, tmp, electron };
  const [done] = await Promise.allSettled([pnpmApart(doing, env, signal, limits)]);
  // On Linux all of it is gone with its sandbox (SETTLE in registry-lock.ts).
  const left = process.platform === "darwin" ? await endLeft(mark) : null;
  if (left) throw new StillRuns(left);
  if (done.status === "rejected") throw signal.aborted ? done.reason : whyNot(done.reason);
  return done.value;
}

/** How long a stop waits for all to be put in the clone, or taken back: moving a few folders takes far less. */
const PUT_MS = 5000;

/** Puts the packages made in the copy in the clone, with the files pnpm changed there. */
async function put(go: Go, folders: string[], files: Changed[]): Promise<void> {
  const { dir, at, tree, env, signal } = go;
  const [ready, was, plan] = [join(at, "ready"), join(at, "was"), join(at, "plan.json")];
  for (const one of [ready, was]) await mkdir(one, { mode: 0o700 });
  const all = { dir, tree, ready, was, files, folders: await take(folders, tree, ready) };
  await writeFile(plan, JSON.stringify(all), { flag: "wx", mode: 0o600 });
  const lock = { ...lockOf(go), own: [ready, was], read: [plan], change: [dir] };
  signal.throwIfAborted();
  // From here a stop lets it end by itself for a while, as the clone would be left half changed.
  const late = new AbortController();
  const stop = () => void setTimeout(() => late.abort(), PUT_MS).unref();
  signal.addEventListener("abort", stop, { once: true });
  await behindRegistryLock(lock, ({ wrap, env: way }) =>
    runIn(at, wrap(["node", "-e", PUT, plan]), { PATH: env.PATH, ...way }, late.signal).catch(
      ({ message }: Error) => {
        if (message.startsWith("Error: ")) throw new NotAdded(`${message.slice(7)}.`);
        if (!existsSync(join(was, ".begun"))) throw new Error(message);
        throw new HalfAdded(
          "iStack was ended while it put the packages in the clone, which may be half changed: node_modules, package.json and the lockfile may not fit together. See what `git status` says, and ask again.",
        );
      },
    ),
  ).finally(() => signal.removeEventListener("abort", stop));
}

/**
 * Adds what is asked for to the clone, its package.json and lockfile changed as `pnpm add` does. Answers what was
 * added, in words. Throws NotAdded, with the clone as it was, when that can't be; any other error but HalfAdded is
 * iStack's own, and leaves the clone so too. `signal` stops it; while all is put in the clone, after a moment (PUT_MS).
 */
export async function addPackages(
  places: AddPlaces,
  ask: Wanted,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  { ms, most = MOST }: Limits = {},
): Promise<string> {
  const { dir, at, settings } = places;
  const [tree, own] = [join(at, "tree"), join(at, "own")];
  const go = { ...places, ask, env, signal, limits: { ms, most }, tree, own };
  await mkdir(tree, { recursive: true, mode: 0o700 });
  const before = String((await readUntrusted(join(dir, LOCKFILE), MOST_LOCKFILE)) ?? "");
  const has = usesElectron(before) || ask.add.some((one) => /^electron(@|$)/.test(one));
  const electron = await makeOwn(own, join(at, "mark"), has);
  await copy(go);
  const folders = await foldersOf(tree);
  const were = await filesOf(tree, ask.in);
  await checkCopy(tree, ask.in, were);
  if (mayLoosen(were[2]?.text ?? null, settings))
    throw new NotAdded(
      `${SETTINGS} was changed, and it says how old a version must be, which only the user may change. Put it back as it is on the default branch, ask again, and make your change after that`,
    );
  const more = await add(go, electron);
  const made = await filesOf(tree, ask.in);
  const refused = lockfileRefusal(made[1]?.text ?? "");
  if (refused) throw new NotAdded(`not all of it is from the npm registry: ${refused}.`);
  const files = were.flatMap(({ path, text }, i): Changed[] => {
    const now = made[i]?.text ?? null;
    return now === null || now === text ? [] : [{ path, was: text, now }];
  });
  const said = `${added(made[0]?.text ?? "{}", ask, files)}${more}`;
  await put(go, folders, files);
  return said;
}
