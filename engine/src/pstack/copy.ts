// A newer pstack than the one iStack ships: what is wrong with it, told without asking anyone, and what in it is
// for the user to say. Kept in a folder of its own beside the ticket store, in the form of vendor/pstack/, where
// runs copy it from (conductor/playbooks.ts). fetch.ts gets it.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DECISIONS_HEADER } from "../conductor/decision-log.ts";
import { readPlaybooks, readVendored, type Vendored } from "../conductor/playbooks.ts";

export const PSTACK_URL = "https://github.com/cursor/plugins";
/** pstack's Claude Code build in that repo. */
export const BUILD = "harness/pstack/claude-code";
/** Not for a run: tools it can't run there, and pictures. As vendor/pstack/ leaves out. */
const LEFT_OUT = /^(?:skills\/statechart|skills\/poteto-mode\/scripts|docs\/guide\/images)\//;
export const isLeftOut = (path: string) => LEFT_OUT.test(path);

const MANIFEST_FILE = ".claude-plugin/plugin.json";
/** The same again, for other tools than Claude Code. */
const OTHER_MANIFEST = "plugin.json";
const MANIFESTS = [MANIFEST_FILE, OTHER_MANIFEST];
/**
 * All a version may hold, in this very case: the texts agents read, and what says what it is. Claude Code runs or
 * loads files of other names by itself, from more places with each of its versions, and before anyone has read them.
 */
const MAY_HOLD =
  /^(?:\.claude-plugin\/plugin\.json|LICENSE|README\.md|plugin\.json|agents\/\w[\w@-]*\.md|(?:skills|docs)(?:\/[\w@-][\w.@-]*)+)$/;

/** What iStack itself leads an agent to, or loads: without one of these a run doesn't work. */
const NEEDED = [
  ...["LICENSE", MANIFEST_FILE, "docs/harness/claude-code.md"],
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
/** What a skill's text runs as Claude Code loads the skill starts so, by Claude Code's own two patterns. */
const COMMAND = /(?:^|\s)!`|```!/;
/** Characters nobody sees: a reader of the text wouldn't know that they are there. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|(?![\t\n])\p{Cc}/u;
/** An emoji is often written so: the second part only says to draw it in colour. */
const EMOJI = /(\p{Extended_Pictographic})\uFE0F/gu;
const hides = (text: string) => HIDDEN.test(text.replace(EMOJI, "$1"));

/** What is wrong with a version itself, in words for the user, and with which file: another look won't help. */
export class Unfit extends Error {
  readonly file: string;
  constructor(why: string, file = "") {
    super(why);
    this.file = file;
  }
}

/** One version of it, as read from GitHub. */
export interface Copy {
  commit: string;
  /** A hash of the files a run gets, by name and content: two commits with the same one are the same to every run. */
  tree: string;
  files: Map<string, { blob: string; text: string }>;
}

/** What tells one version from another before any of its files has come. */
export type Version = Pick<Copy, "commit" | "tree">;

/** What is wrong with a version's list of files; null for nothing. */
export function fileWrong(paths: string[]): Unfit | null {
  const cased = new Map<string, string>();
  for (const path of paths) {
    if (!MAY_HOLD.test(path))
      return new Unfit("it brings a file iStack doesn't let in, as that could run by itself", path);
    // A Mac's disk takes names that differ only in their case for one, so one file would hide another.
    const parts = path.split("/");
    for (const [i] of parts.entries()) {
      const name = parts.slice(0, i + 1).join("/");
      if ((cased.get(name.toLowerCase()) ?? name) !== name)
        return new Unfit("two of its files have the same name on a Mac", path);
      cased.set(name.toLowerCase(), name);
    }
  }
  return null;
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

const textIn = ({ files }: Pick<Copy, "files">, path: string) => files.get(path)?.text ?? "{}";
const version = (copy: Copy): string => JSON.parse(textIn(copy, MANIFEST_FILE)).version ?? "";

function manifestWrong(text: string): string | null {
  try {
    const manifest = JSON.parse(text);
    if (manifest?.name !== "pstack") return "it isn't called pstack any more";
    const { version: said } = manifest;
    if (typeof said !== "string" || !/^\d+\.\d+\.\d+$/.test(said))
      return "it doesn't say its version";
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
  if (files.get(LOG_TEMPLATE)?.text.split("\n")[0] !== DECISIONS_HEADER)
    return "its decision log has other columns than iStack reads";
  const more = asksMore(copy);
  if (more) return `one of its ${more}s asks for more than iStack lets it`;
  const manifests = MANIFESTS.filter((path) => files.has(path));
  return manifests.map((path) => manifestWrong(textIn(copy, path))).find(Boolean) ?? null;
}

/** Whether one version's number is lower than another's. */
function isLower(one: string, other: string): boolean {
  const [a, b] = [one, other].map((text) => text.split(".").map(Number)) as [number[], number[]];
  const at = a.findIndex((part, i) => part !== b[i]);
  return at >= 0 && (a[at] ?? 0) < (b[at] ?? 0);
}

/** What a file says of the licence, if that is its to say. */
const licenceOf = (file: string, text = "{}"): unknown =>
  file === "LICENSE" ? text : MANIFESTS.includes(file) && JSON.parse(text).license;

/** What in it is for the user to say, whatever a reader makes of it, and in which file: against the pstack in `using`. */
export async function doubts(copy: Copy, using: string): Promise<{ file: string; why: string }[]> {
  const old = new Map(await readPlaybooks(using));
  const changed = [...copy.files].filter(([file, { text }]) => old.get(file) !== text);
  const licensed = changed.filter(
    ([file, { text }]) => licenceOf(file, text) !== licenceOf(file, old.get(file)),
  );
  const { version: before } = await readVendored(using);
  return [
    ...changed
      .filter(([, { text }]) => hides(text))
      .map(([file]) => ({ file, why: "It holds characters that nobody can see" })),
    ...licensed.slice(0, 1).map(([file]) => ({ file, why: "Its licence isn't the one it had" })),
    ...(isLower(version(copy), before)
      ? [{ file: MANIFEST_FILE, why: "Its number is lower than that of the one in use" }]
      : []),
  ];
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
  const [making, old] = [`${dir}.making`, `${dir}.old`];
  for (const left of [making, old]) await rm(left, { recursive: true, force: true });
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
  // Swapped in one step, as a run may be copying from the one there.
  await rename(dir, old).catch(() => {}); // there is none
  await rename(making, dir);
  await rm(old, { recursive: true, force: true });
  return { manifest: manifestOf(list), version: said.version };
}

/** git's id of a file with these bytes. */
export const blobOf = (bytes: Buffer) =>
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
