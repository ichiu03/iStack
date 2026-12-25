// Getting pstack from GitHub, and showing what changed in it. Each look has a repo of its own, deleted after:
// one that git was stopped in the middle of would refuse the next look. No login goes along, no other address
// is followed, and only pstack's own files come.
import { createHash } from "node:crypto";
import { mkdir, readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import { git, gitBytes, hardened, SAFE } from "../conductor/isolation.ts";
import { BUILD, blobOf, type Copy, fileWrong, isLeftOut, Unfit, type Version } from "./copy.ts";

/** Where one look at GitHub works. */
export interface Source {
  /** A folder of its own, which goes with it. */
  dir: string;
  url: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}

const MOST = { files: 500, bytes: 4 * 1024 * 1024, fetched: 32 * 1024 * 1024 };
const TOO_BIG = "it is too big to be read";
const SIZE_MS = 200;

const repoOf = ({ dir }: Source) => join(dir, "repo.git");

/** git's environment: with an empty home folder, as a login may be kept there, and nobody to ask for one. */
const envOf = ({ dir, env }: Source): NodeJS.ProcessEnv => ({
  ...hardened(env),
  ...{ HOME: join(dir, "nobody"), GIT_ASKPASS: "false", GIT_INDEX_FILE: join(dir, "index") },
});

/** Runs git in the look's repo, with `input` on its stdin. */
const inRepo = (source: Source, args: string[], input?: string, signal = source.signal) =>
  gitBytes(
    [...SAFE, `--git-dir=${repoOf(source)}`, ...args],
    envOf(source),
    120_000,
    input,
    signal,
  );

/** The bytes in a folder that is being written to. */
async function sizeOf(dir: string): Promise<number> {
  const all = await readdir(dir, { recursive: true }).catch(() => []);
  const sizes = all.map((path) =>
    stat(join(dir, path)).then(
      ({ size }) => size,
      () => 0, // gone since
    ),
  );
  return (await Promise.all(sizes)).reduce((sum, size) => sum + size, 0);
}

/** What git calls it in the look's repo: it must have a name for a fetch without the files. */
const REMOTE = "pstack";
const FETCH = [
  ...["-c", "http.followRedirects=false", "-c", "credential.helper=", "-c", "fetch.unpackLimit=1"],
  ...["-c", "fetch.negotiationAlgorithm=noop", "fetch", "-q", "--depth=1", "--no-tags"],
  ...["--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none"],
];

/** Fetches `what`, but stops once it brings more than a pstack ever would. */
async function fetching(source: Source, what: string[], input?: string): Promise<void> {
  const tooBig = new AbortController();
  const timer = setInterval(async () => {
    if ((await sizeOf(repoOf(source))) > MOST.fetched) tooBig.abort();
  }, SIZE_MS);
  try {
    const signal = AbortSignal.any([source.signal, tooBig.signal]);
    const from = ["-c", `remote.${REMOTE}.url=${source.url}`];
    await inRepo(source, [...from, ...FETCH, REMOTE, ...what], input, signal);
  } catch (error) {
    throw tooBig.signal.aborted ? new Unfit(TOO_BIG) : error;
  } finally {
    clearInterval(timer);
  }
}

/** A file of the build as git lists it: its mode, kind, id and path. */
const LISTED = /^(\d+) \w+ ([0-9a-f]+)\t(.+)$/s;

interface Listed {
  mode: string;
  blob: string;
  path: string;
}

/** The files of the build at that commit that a run gets, in git's order. */
async function listed(source: Source, commit: string): Promise<Listed[]> {
  const all = await inRepo(source, ["ls-tree", "-r", "-z", `${commit}:${BUILD}`]);
  const lines = all.toString("utf8").split("\0").filter(Boolean);
  const files = lines.map((line) => {
    const [, mode = "", blob = "", path = ""] = LISTED.exec(line) ?? [];
    return { mode, blob, path };
  });
  return files.filter(({ path }) => !isLeftOut(path));
}

/** The repo's newest commit, or the one asked for, and its pstack; none of its files have come yet. */
export async function commitAt(source: Source, commit = "HEAD"): Promise<Version> {
  await mkdir(join(source.dir, "nobody"), { recursive: true, mode: 0o700 });
  await git([...SAFE, "init", "-q", "--bare", repoOf(source)], envOf(source), 30_000);
  await fetching(source, [`+${commit}:refs/newest`]);
  const found = (await inRepo(source, ["rev-parse", "refs/newest"])).toString("utf8").trim();
  const files = JSON.stringify(await listed(source, found));
  return { commit: found, tree: createHash("sha256").update(files).digest("hex") };
}

/** The same files, by path, each with its id; Unfit when one isn't a plain file, or may not be there. */
function wantedOf(files: Listed[]): Map<string, string> {
  const link = files.find(({ mode }) => !mode.startsWith("100"));
  if (link) throw new Unfit("one of its files is a link", link.path);
  const wrong = fileWrong(files.map(({ path }) => path));
  if (wrong) throw wrong;
  if (files.length > MOST.files) throw new Unfit(TOO_BIG);
  return new Map(files.map(({ path, blob }) => [path, blob]));
}

/** Whether they are too big together, as git has them: told before any is read. */
async function areTooBig(source: Source, ids: string): Promise<boolean> {
  const listed = (
    await inRepo(source, ["cat-file", "--batch-check=%(objectsize)"], ids)
  ).toString();
  return listed.split("\n").reduce((sum, size) => sum + Number(size), 0) > MOST.bytes;
}

/** Reads that version, but for what a run doesn't get; Unfit when it isn't all plain text files. */
export async function readCopy(source: Source, at: Version): Promise<Copy> {
  const wanted = wantedOf(await listed(source, at.commit));
  const ids = [...wanted.values()].map((blob) => `${blob}\n`).join("");
  await fetching(source, ["--stdin"], ids);
  if (await areTooBig(source, ids)) throw new Unfit(TOO_BIG);
  // Each as "<id> blob <size>", a line's end, its bytes and another line's end, in the order asked.
  let rest = await inRepo(source, ["cat-file", "--batch"], ids);
  const files: Copy["files"] = new Map();
  for (const [path, blob] of wanted) {
    const start = rest.indexOf(10) + 1;
    const end = start + Number(rest.toString("latin1", 0, start).trim().split(" ").at(-1));
    const bytes = rest.subarray(start, end);
    if (blobOf(bytes) !== blob) throw new Error(`git didn't give all of ${path}`);
    const text = bytes.toString("utf8");
    const isText = Buffer.from(text).equals(bytes) && !/[\0\r]/.test(text);
    if (!isText) throw new Unfit("one of its files isn't plain text", path);
    files.set(path, { blob, text });
    rest = rest.subarray(end + 1);
  }
  return { ...at, files };
}

/** git's id of the files in `dir`, byte for byte: nothing in them says how git is to read them. */
async function treeOf(source: Source, dir: string): Promise<string> {
  const within = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = within.flatMap((one) => (one.isFile() ? [join(one.parentPath, one.name)] : []));
  const whole = files.map((file) => `${file}\n`).join("");
  const ids = await inRepo(source, ["hash-object", "-w", "--no-filters", "--stdin-paths"], whole);
  const blobs = ids.toString("utf8").split("\n");
  const index = files.map((file, i) => `100644 ${blobs[i]}\t${relative(dir, file)}\n`).join("");
  await inRepo(source, ["read-tree", "--empty"]);
  await inRepo(source, ["update-index", "--add", "--index-info"], index);
  return (await inRepo(source, ["write-tree"])).toString("utf8").trim();
}

/** All that changed between two versions' folders, as git shows it. */
export async function changes(source: Source, before: string, after: string): Promise<string> {
  const [old, now] = [await treeOf(source, before), await treeOf(source, after)];
  const how = ["--text", "--no-color", "--no-ext-diff", "--no-textconv"];
  return (await inRepo(source, ["diff", ...how, old, now])).toString("utf8");
}
