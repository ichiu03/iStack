// The files a run's branch really changes, read from the engine's mirror and put as GitHub lists a pull
// request's, so that what judges a pull request's files judges these the same way before anything is pushed.
import { type Clone, defaultTip, git, hardened, SAFE } from "./isolation.ts";
import { type ChangedFile, EMPTY, PICTURE_OR_FONT } from "./risk.ts";

/** iStack doesn't take a run's change as trivial, so nothing of it was pushed (trivial.ts). Its message says why. */
export class NotTrivial extends Error {}

/** What a branch changes since it left the default branch. */
export interface BranchChange {
  files: ChangedFile[];
  /** The files among them that are links. */
  links: Set<string>;
  /** Every file of the default branch. */
  before: string[];
}

const STATUS: Record<string, string> = {
  ...{ A: "added", M: "modified", D: "removed", R: "renamed", C: "copied", T: "changed" },
};
const LINK = "120000";
const SUBMODULE = "160000";

interface Entry {
  mode: string;
  was: string;
  sha: string;
  status: string;
  paths: string[];
}

/** The entries of `git diff --raw -z`. */
function entriesOf(raw: string): Entry[] {
  const fields = raw.split("\0");
  const found: Entry[] = [];
  for (let at = 0; at + 1 < fields.length; ) {
    const about = /^:\d+ (\d+) (\S+) (\S+) ([A-Z])\d*$/.exec(fields[at] ?? "");
    const [, mode = "", was = "", sha = "", letter = ""] = about ?? [];
    const status = STATUS[letter];
    if (!status) throw new Error("git lists a change that isn't one of a plain file");
    const next = at + (/^[RC]/.test(letter) ? 3 : 2);
    found.push({ mode, was, sha, status, paths: fields.slice(at + 1, next) });
    at = next;
  }
  return found;
}

const linesIn = (patch: string) => patch.split("\n").filter((line) => /^[-+]/.test(line)).length;

/**
 * A file with its part of the diff; without `patch`, and with `changes`, when git shows none of what changed.
 * A picture or a font has none, as on GitHub: any other such file counts as hidden there too.
 */
function asListed({ was, sha, status, paths }: Entry, part: string): ChangedFile {
  const [from = "", filename = from] = paths;
  const start = part.indexOf("\n@@ ");
  const patch = start < 0 ? undefined : part.slice(start + 1).replace(/\n$/, "");
  const unread = was !== sha && sha !== EMPTY && !/^0+$/.test(sha);
  const hidden = unread && !PICTURE_OR_FONT.test(filename);
  return {
    ...{ filename, status, sha },
    ...(paths.length > 1 && { previous_filename: from }),
    ...(patch === undefined ? { changes: hidden ? 1 : 0 } : { patch, changes: linesIn(patch) }),
  };
}

/** Throws when git can't say, or what it says can't be read whole. */
export async function branchChange(
  clone: Clone,
  tip: string,
  env: NodeJS.ProcessEnv,
): Promise<BranchChange> {
  const g = (...args: string[]) => git(["-C", clone.mirror, ...SAFE, ...args], hardened(env));
  const main = await defaultTip(clone, env);
  const from = (await g("merge-base", main, tip)).trim();
  const diff = (...how: string[]) =>
    g("diff", "--find-renames", "--no-ext-diff", "--no-textconv", "--no-color", ...how, from, tip);
  const entries = entriesOf(await diff("--raw", "-z", "--no-abbrev"));
  const parts = `\n${await diff("--patch")}`.split("\ndiff --git ").slice(1);
  // Also a file that became a link: its diff has two parts.
  if (parts.length !== entries.length) throw new Error("git's diff doesn't show every file");
  if (entries.some(({ mode }) => mode === SUBMODULE)) throw new Error("it brings in a submodule");
  const links = entries.filter(({ mode }) => mode === LINK).map(({ paths }) => paths.at(-1) ?? "");
  return {
    files: entries.map((one, at) => asListed(one, parts[at] ?? "")),
    links: new Set(links),
    before: (await g("ls-tree", "-r", "-z", "--name-only", main)).split("\0").filter(Boolean),
  };
}
