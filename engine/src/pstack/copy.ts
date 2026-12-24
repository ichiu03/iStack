// A newer pstack than the one iStack ships: got from GitHub, the files a run needs picked out of it, and
// what is wrong with them told without asking anyone. Kept in a folder of its own beside the ticket
// store, in the form of vendor/pstack/, where runs copy it from (conductor/playbooks.ts).
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DECISIONS_HEADER } from "../conductor/decision-log.ts";
import { git, gitBytes, hardened, SAFE } from "../conductor/isolation.ts";
import { readVendored, type Vendored } from "../conductor/playbooks.ts";

export const PSTACK_URL = "https://github.com/cursor/plugins";
/** pstack's Claude Code build in that repo. */
const BUILD = "harness/pstack/claude-code";
/** Not for a run: tools it can't run there, and pictures. As vendor/pstack/ leaves out. */
const LEFT_OUT = /^(?:skills\/statechart|skills\/poteto-mode\/scripts|docs\/guide\/images)\//;

/** What iStack itself leads an agent to, or loads: without one of these a run doesn't work. */
const NEEDED = [
  ...["LICENSE", ".claude-plugin/plugin.json", "docs/harness/claude-code.md"],
  ...["agents/poteto-agent.md", "agents/comment-sicko.md"],
  ...["poteto-mode", "figure-it-out", "no-comments", "show-me-your-work"].map(
    (name) => `skills/${name}/SKILL.md`,
  ),
  ...["bug-fix", "feature", "refactoring", "investigation"].map(
    (name) => `skills/poteto-mode/playbooks/${name}.md`,
  ),
];
const LOG_TEMPLATE = "skills/show-me-your-work/references/decision-log-template.tsv";

/**
 * What a plugin's manifest and the heads of its agents' and skills' files may say. Anything else, such as `hooks`,
 * `tools` or `allowed-tools`, could load or allow something.
 */
const MANIFEST = new Set([
  ...["$schema", "name", "version", "description", "author", "homepage", "repository"],
  ...["license", "keywords"],
]);
const HEADS = new Map([
  ["agent", new Set(["name", "description", "model", "is_background", "readonly", "color"])],
  [
    "skill",
    new Set([
      ...["name", "description", "disable-model-invocation", "icon", "color", "paths", "license"],
      ...["version", "argument-hint"],
    ]),
  ],
]);
/** A command in a skill's text that Claude Code runs as it loads the skill. */
const COMMAND = /(?:^|\s)!`[^`\n]+`|^\s*```+!/m;
/** Where a plugin keeps what Claude Code runs or loads by itself. */
const RUNS =
  /^(?:hooks|commands|monitors|bin|output-styles|themes)\/|(?:^|\/)(?:\.mcp|\.lsp|hooks|settings[\w.]*)\.json$/;
const PLAIN_PATH = /^(?!.*(?:^|\/)\.\.?(?:\/|$))[\w.@/-]+$/;
/** Characters nobody sees: a reader of the text wouldn't know that they are there. */
const HIDDEN = /[\p{Cf}\p{Co}\p{Cn}]|(?![\t\n\r])\p{Cc}/u;

/** What is wrong with a version itself, in words for the user: another look won't help. */
export class Unfit extends Error {}

const MOST = { files: 500, bytes: 4 * 1024 * 1024 };

/** One version of it, as read from GitHub. */
export interface Copy {
  commit: string;
  /** git's id of the whole build at that commit: two commits with the same one have the same pstack. */
  tree: string;
  files: Map<string, { blob: string; text: string }>;
}

export interface Source {
  /** iStack's folder for it: `~/.istack/pstack`. */
  home: string;
  url: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}

/** Runs git in iStack's own bare copy of the repo. */
const inRepo = ({ home, env, signal }: Source, ...args: string[]) =>
  git([...SAFE, "-C", join(home, "repo.git"), ...args], hardened(env), 120_000, signal);

/** The newest commit of the repo, and its pstack; nothing of it is read yet. */
export async function newest(source: Source): Promise<Pick<Copy, "commit" | "tree">> {
  const { home, url, env, signal } = source;
  await mkdir(home, { recursive: true, mode: 0o700 });
  await git(
    [...SAFE, "init", "-q", "--bare", join(home, "repo.git")],
    hardened(env),
    30_000,
    signal,
  );
  await inRepo(
    source,
    "fetch",
    "-q",
    "--depth",
    "1",
    "--no-tags",
    "--force",
    url,
    "HEAD:refs/newest",
  );
  const ids = await inRepo(source, "rev-parse", "refs/newest", `refs/newest:${BUILD}`);
  const [commit = "", tree = ""] = ids.trim().split("\n");
  return { commit, tree };
}

/** A file of the build as git lists it: its mode, kind, id, size and path. */
const LISTED = /^(\d+) \w+ ([0-9a-f]+) +(\d+|-)\t(.+)$/s;

/** The files a run needs, by path, each with its id; Unfit when one isn't a plain file, or there is too much. */
function wantedOf(listed: string): Map<string, string> {
  const wanted = new Map<string, string>();
  let bytes = 0;
  for (const line of listed.split("\0").filter(Boolean)) {
    const [, mode = "", blob = "", size = "", path = ""] = LISTED.exec(line) ?? [];
    if (LEFT_OUT.test(path)) continue;
    if (!PLAIN_PATH.test(path)) throw new Unfit("a file in it has a name iStack doesn't take");
    if (!mode.startsWith("100")) throw new Unfit(`${path} is a link, not a file`);
    bytes += Number(size);
    wanted.set(path, blob);
  }
  if (wanted.size > MOST.files || bytes > MOST.bytes) throw new Unfit("it is too big to be read");
  return wanted;
}

/** Reads that version, but for what a run doesn't need; Unfit when it isn't all plain text files. */
export async function readCopy(source: Source, at: Pick<Copy, "commit" | "tree">): Promise<Copy> {
  const { home, env, signal } = source;
  const wanted = wantedOf(await inRepo(source, "ls-tree", "-r", "-z", "-l", at.tree));
  const from = [...SAFE, "-C", join(home, "repo.git"), "cat-file", "--batch"];
  const ids = [...wanted.values()].map((blob) => `${blob}\n`).join("");
  // Each as "<id> blob <size>", a line's end, its bytes and another line's end, in the order asked.
  let rest = await gitBytes(from, hardened(env), 60_000, ids, signal);
  const files: Copy["files"] = new Map();
  for (const [path, blob] of wanted) {
    const start = rest.indexOf(10) + 1;
    const end = start + Number(rest.toString("latin1", 0, start).trim().split(" ").at(-1));
    const text = rest.toString("utf8", start, end);
    if (!Buffer.from(text).equals(rest.subarray(start, end))) throw new Unfit(`${path} isn't text`);
    files.set(path, { blob, text });
    rest = rest.subarray(end + 1);
  }
  return { ...at, files };
}

/** Whether the head of a file says no more than `may`. One that isn't plainly a key a line is more, since YAML has other ways to say one. */
function headFits(text: string, may: ReadonlySet<string>): boolean {
  if (!/^[\s\uFEFF]*---/.test(text)) return true; // it has none
  const [, head] = /^---\n([\s\S]*?)\n---\n/.exec(text) ?? [];
  // Below a key at the start of its line, an indented line is part of what that key says.
  const lines = head?.split("\n").filter((line, at) => at === 0 || !/^\s+\S/.test(line));
  const keyOf = (line: string) => /^([A-Za-z][\w-]*):(?: |$)/.exec(line)?.[1] ?? "";
  return lines?.every((line) => may.has(keyOf(line))) ?? false;
}

/** The files Claude Code loads by itself, by what they are. */
const kindOf = (path: string) => {
  if (path.startsWith("agents/")) return "agent";
  return /(?:^|\/)SKILL\.md$/i.test(path) ? "skill" : "";
};

/** The kind of the first file in it that asks for more than a text to read. */
const asksMore = ({ files }: Copy): string | undefined =>
  [...HEADS.keys()].find((kind) =>
    [...files].some(([path, { text }]) => {
      const may = kindOf(path) === kind && HEADS.get(kind);
      return may && (!headFits(text, may) || COMMAND.test(text));
    }),
  );

const version = (copy: Copy): string =>
  JSON.parse(copy.files.get(".claude-plugin/plugin.json")?.text ?? "{}").version ?? "";

function manifestWrong(text: string): string | null {
  try {
    const manifest = JSON.parse(text);
    if (manifest?.name !== "pstack") return "it isn't called pstack any more";
    if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) return "it doesn't say its version";
    const more = Object.keys(manifest).find((key) => !MANIFEST.has(key));
    return more ? "it asks Claude Code to load more than skills and agents" : null;
  } catch {
    return "Claude Code couldn't read what it is";
  }
}

/** Why a run couldn't work with it, or would run something outside its sandbox; null when neither. */
export function wrongWith(copy: Copy): string | null {
  const { files } = copy;
  const missing = NEEDED.find((path) => !files.has(path));
  if (missing) return `${missing}, which iStack uses, isn't in it any more`;
  if ([...files.keys()].some((path) => RUNS.test(path)))
    return "it brings something Claude Code would run by itself, outside the agents' limits";
  if (files.get(LOG_TEMPLATE)?.text.split("\n")[0] !== DECISIONS_HEADER)
    return "its decision log has other columns than iStack reads";
  const more = asksMore(copy);
  if (more) return `one of its ${more}s asks for more than iStack lets it`;
  return manifestWrong(files.get(".claude-plugin/plugin.json")?.text ?? "");
}

/** The files, new or changed since the pstack in `using`, that hold a character nobody sees. */
export async function newlyHidden({ files }: Copy, using: string): Promise<string[]> {
  const { files: old } = await readVendored(using);
  const hides = [...files].filter(
    ([path, { blob, text }]) => old[path] !== blob && HIDDEN.test(text),
  );
  return hides.map(([path]) => path);
}

/** Whether it has the very files of the pstack in `using`: its repo changed elsewhere, or in what is left out. */
export async function isSame({ files }: Copy, using: string): Promise<boolean> {
  const { files: old } = await readVendored(using);
  const same = [...files].every(([path, { blob }]) => old[path] === blob);
  return same && Object.keys(old).length === files.size;
}

export const folderOf = (home: string, tree: string) => join(home, tree);

const manifestOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** Keeps it in its own folder, whole or not at all; answers a hash of its list of files. */
export async function keep(
  home: string,
  copy: Copy,
): Promise<{ manifest: string; version: string }> {
  const dir = folderOf(home, copy.tree);
  const making = `${dir}.making`;
  for (const old of [dir, making]) await rm(old, { recursive: true, force: true });
  const files = Object.fromEntries([...copy.files].map(([path, { blob }]) => [path, blob]));
  const source = `${PSTACK_URL}/tree/${copy.commit}/${BUILD}`;
  const said: Vendored = { source, version: version(copy), commit: copy.commit, files };
  const list = `${JSON.stringify(said, null, 2)}\n`;
  const all = [
    ...[...copy.files].map(([path, { text }]) => [path, text] as const),
    ["vendored.json", list] as const,
  ];
  for (const [path, text] of all) {
    await mkdir(dirname(join(making, path)), { recursive: true, mode: 0o700 });
    await writeFile(join(making, path), text, { mode: 0o400 });
  }
  await rename(making, dir);
  return { manifest: manifestOf(list), version: said.version };
}

const blobOf = (bytes: Buffer) =>
  createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/** Whether what is kept is still, byte for byte, what was checked. */
export async function isWhole(dir: string, manifest: string): Promise<boolean> {
  try {
    if (manifestOf(await readFile(join(dir, "vendored.json"), "utf8")) !== manifest) return false;
    const { files } = await readVendored(dir);
    const same = Object.entries(files).map(
      async ([path, blob]) => blobOf(await readFile(join(dir, path))) === blob,
    );
    return (await Promise.all(same)).every(Boolean);
  } catch {
    return false;
  }
}

/** What changed between two versions' folders, as git shows it. */
export async function changes(source: Source, before: string, after: string): Promise<string> {
  const { home, signal } = source;
  const index = join(home, "index");
  const env = hardened({ ...source.env, GIT_INDEX_FILE: index });
  const treeOf = async (dir: string) => {
    await rm(index, { force: true });
    const at = [...SAFE, "-C", dir, `--git-dir=${join(home, "repo.git")}`, `--work-tree=${dir}`];
    await git([...at, "add", "-A", "-f", "--", "."], env, 60_000, signal);
    return (await git([...at, "write-tree"], env, 60_000, signal)).trim();
  };
  const [old, now] = [await treeOf(before), await treeOf(after)];
  return inRepo(source, "diff", "--no-color", "--no-ext-diff", "--no-textconv", old, now);
}
