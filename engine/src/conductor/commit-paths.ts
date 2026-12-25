// How many paths a run's commits change, worked out before git is asked to list them. A folder is
// stored once however often it is used, so a pack of a few hundred bytes can hold a folder of ten
// links to a folder of ten links to another: `git log --name-only` would hold every one of the
// millions of paths that makes. This looks at each folder once, and adds up what is in it.

import { Refused } from "./left-out.ts";

/** The most one commit may change: paths, folders included, and their bytes; and how deep they go. */
export const PATH_LIMITS = { paths: 100_000, bytes: 32 * 1024 * 1024, depth: 200 };
/** The most of git's folders this reads, in bytes, and the most entries it compares. */
const READ_BYTES = 64 * 1024 * 1024;
const COMPARED = 10_000_000;
const TOO_MANY = "its commits change too many folders to check";

/** A folder's entries by name: each one's id, and whether it is a folder itself. */
type Folder = Map<string, { id: string; folder: boolean }>;

/** Reads git's tree objects: their bytes as latin1 text, in the order asked. */
export type ReadTrees = (ids: string[]) => Promise<string[]>;

/** One path before and after: a folder's id, or null where there is no folder. */
type Pair = [before: string | null, after: string | null];
const keyOf = ([before, after]: Pair) => `${before}:${after}`;

/** The entries of a tree object: `<mode> <name>\0<id>`, one after another. */
function entries(body: string, idBytes: number): Folder {
  const folder: Folder = new Map();
  for (let at = 0; at < body.length; ) {
    const [space, nul] = [body.indexOf(" ", at), body.indexOf("\0", at)];
    if (space < 0 || nul < space) throw new Error("couldn't read its commits");
    const id = Buffer.from(body.slice(nul + 1, nul + 1 + idBytes), "latin1").toString("hex");
    folder.set(body.slice(space + 1, nul), { id, folder: /^0?4/.test(body.slice(at, space)) });
    at = nul + 1 + idBytes;
  }
  return folder;
}

/** What differs between two folders, each with its name and, where it is a folder, its own pair. */
function changes(before: Folder, after: Folder): { name: string; under: Pair | null }[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].flatMap((name) => {
    const [was, is] = [before.get(name), after.get(name)];
    if (was?.id === is?.id && was?.folder === is?.folder) return [];
    const under: Pair = [was?.folder ? was.id : null, is?.folder ? is.id : null];
    return [{ name, under: under[0] || under[1] ? under : null }];
  });
}

type Change = ReturnType<typeof changes>[number];
interface Size {
  paths: number;
  bytes: number;
}

/** What differs under each pair of folders, each looked at once, however often it is used. */
class Changes {
  readonly #read: ReadTrees;
  readonly #idBytes: number;
  readonly #folders = new Map<string, Folder>();
  readonly #changes = new Map<string, Change[]>();
  readonly #sizes = new Map<string, Size>();
  #bytes = 0;
  #compared = 0;

  constructor(read: ReadTrees, idBytes: number) {
    this.#read = read;
    this.#idBytes = idBytes;
  }

  /** Compares these pairs and everything under them, a level of folders at a time. */
  async compare(pairs: Pair[]): Promise<void> {
    let level = pairs;
    for (let depth = 0; level.length; depth += 1) {
      if (depth > PATH_LIMITS.depth) {
        throw new Refused(`its commits have folders over ${PATH_LIMITS.depth} deep`);
      }
      await this.#load(level);
      const under = level.flatMap((pair) => this.#under(pair));
      level = [...new Map(under.map((pair) => [keyOf(pair), pair])).values()];
    }
  }

  /** What a compared pair comes to, everything under it included. */
  size(pair: Pair): Size {
    const known = this.#sizes.get(keyOf(pair));
    if (known) return known;
    const total = { paths: 0, bytes: 0 };
    for (const { name, under } of this.#changes.get(keyOf(pair)) ?? []) {
      const inside = under ? this.size(under) : { paths: 0, bytes: 0 };
      total.paths += 1 + inside.paths;
      total.bytes += (name.length + 1) * (1 + inside.paths) + inside.bytes;
    }
    this.#sizes.set(keyOf(pair), total);
    return total;
  }

  async #load(pairs: Pair[]): Promise<void> {
    const wanted = pairs.flat().filter((id) => id !== null && !this.#folders.has(id));
    const ids = [...new Set(wanted)] as string[];
    const bodies = ids.length ? await this.#read(ids) : [];
    for (const [i, id] of ids.entries()) {
      const body = bodies[i] ?? "";
      this.#bytes += body.length;
      if (this.#bytes > READ_BYTES) throw new Refused(TOO_MANY);
      this.#folders.set(id, entries(body, this.#idBytes));
    }
  }

  /** Compares one pair, unless it has been; answers the pairs of folders that differ in it. */
  #under(pair: Pair): Pair[] {
    if (this.#changes.has(keyOf(pair))) return [];
    const [before, after] = pair.map((id) => (id && this.#folders.get(id)) || new Map());
    this.#compared += before.size + after.size;
    if (this.#compared > COMPARED) throw new Refused(TOO_MANY);
    const changed = changes(before, after);
    this.#changes.set(keyOf(pair), changed);
    return changed.flatMap(({ under }) => (under ? [under] : []));
  }
}

/**
 * Throws when a commit changes more than PATH_LIMITS. `trees` are the root folders' ids in order:
 * where the work starts, then each of its commits'.
 */
export async function checkPaths(trees: string[], read: ReadTrees): Promise<void> {
  const found = new Changes(read, (trees[0] ?? "").length / 2);
  const roots = trees.slice(1).map((tree, i): Pair => [trees[i] ?? null, tree]);
  await found.compare(roots);
  for (const { paths, bytes } of roots.map((root) => found.size(root))) {
    if (paths <= PATH_LIMITS.paths && bytes <= PATH_LIMITS.bytes) continue;
    const most = `over ${PATH_LIMITS.paths}, or names too long`;
    throw new Refused(`one of its commits changes too many paths: ${most}`);
  }
}
