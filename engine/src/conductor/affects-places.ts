// Where in a repo a name leads, for affects.ts: which files an import, an address or a text in a script or
// a settings file stands for. Of two that could be meant, both are.
import { posix } from "node:path";
import { isHarmless, isNodes, type Load } from "./affects-code.ts";

export const SCRIPT = /\.[cm]?[jt]s$/i;

export const fold = (name: string) => name.normalize("NFC").toLowerCase();
const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const folderOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf("/"), 0));

const CODE_END = /(?:\.d)?\.[cm]?[jt]sx?$/;
/** A script's name in full, one for all the ways its ending may be written: `./a.js` may be `a.ts`. */
const inFull = (name: string) => name.replace(CODE_END, ".js");
/** What an import may call a file, its ending left out: `./a` and `./a.js` may be `a.ts` or `a.d.ts`. */
const stemOf = (path: string) =>
  path
    .replace(/\.d(\.\w+)\.[cm]?ts$/, "$1")
    .replace(CODE_END, "")
    .replace(/\.(?:json|node|wasm)$/, "");

/** Settings that say what an outside name stands for. */
const RENAMES =
  /\b(?:paths|baseUrl|rootDirs|typeRoots|alias|moduleNameMapper|customConditions)["']?\s*:|\b(?:link|file|portal|workspace):/;
export const SETS_NAMES =
  /(?:^|\/)(?:package\.json|pnpm-workspace\.yaml|[tj]sconfig[^/]*\.json|[^/]+\.config\.[^/]+)$/i;

/** What a repo's settings say of the names that aren't files. */
interface Names {
  /** Packages it declares, and gets from elsewhere. */
  declared: Set<string>;
  /** Whether an outside name may stand for something in the repo. */
  renamed: boolean;
}

/** By the texts of the files that `SETS_NAMES` tells. */
export function namesOf(settings: Map<string, string | null>): Names {
  const declared = new Set<string>();
  const own = new Set<unknown>();
  let renamed = false;
  for (const [path, text] of settings) {
    renamed ||= text === null || RENAMES.test(text);
    if (lastPart(path) !== "package.json" || text === null) continue;
    try {
      const { name, dependencies, devDependencies, ...rest } = JSON.parse(text);
      own.add(name);
      const all = { ...dependencies, ...devDependencies, ...rest.peerDependencies };
      for (const one of Object.keys({ ...all, ...rest.optionalDependencies })) declared.add(one);
    } catch {
      renamed = true;
    }
  }
  for (const name of own) declared.delete(String(name));
  return { declared, renamed };
}

/** The path that `name` leads to from the folder `from`; null when that is outside the repo. */
function within(from: string, name: string): string | null {
  const path = posix.join(from, name).replace(/\/+$/, "");
  if (name.startsWith("/") || path === ".." || path.startsWith("../")) return null;
  return path === "." ? "" : path;
}

/** A name as it may be meant: as it is, or as the address it is written as. */
function meant(name: string): string[] {
  const address = name.replace(/[?#].*$/s, "");
  try {
    return [...new Set([name, address, decodeURIComponent(address)])];
  } catch {
    return [name, address];
  }
}

const put = (all: Map<string, string[]>, key: string, path: string) => {
  const had = all.get(key);
  if (had) had.push(path);
  else all.set(key, [path]);
};

/** Some of a repo's files, by what they may be called. */
export class Places {
  readonly #byPath = new Map<string, string[]>();
  readonly #byStem = new Map<string, string[]>();
  readonly #byName = new Map<string, string[]>();
  /** Folders by their own name, each once. */
  readonly #folders = new Map<string, Set<string>>();
  readonly #under = new Map<string, string[]>();
  readonly #names: Names;

  constructor(paths: Iterable<string>, names: Names = { declared: new Set(), renamed: true }) {
    this.#names = names;
    for (const path of new Set(paths)) this.#add(path, fold(path));
  }

  #add(path: string, key: string): void {
    put(this.#byPath, key, path);
    put(this.#byStem, stemOf(key), path);
    put(this.#byName, inFull(lastPart(key)), path);
    for (let folder = folderOf(key); ; folder = folderOf(folder)) {
      put(this.#under, folder, path);
      if (!folder) return;
      const alike = this.#folders.get(lastPart(folder)) ?? new Set();
      this.#folders.set(lastPart(folder), alike.add(folder));
    }
  }

  /** The files that something a script asks for may be; null when nobody can tell. */
  asked(load: Load, from: string): string[] | null {
    const { name, how } = load;
    if (how === "module" && !/^\.{1,2}(?:\/|$)/.test(name)) return this.#outside(load);
    if (/^[a-z][a-z\d+.-]*:/i.test(name))
      return how === "url" && /^https?:/i.test(name) ? [] : null;
    const paths = meant(name).map((one) => within(how === "file" ? "" : folderOf(from), one));
    const found = paths.flatMap((at) => (at === null ? [] : this.#at(fold(at), how === "module")));
    return paths.includes(null) || !found.length ? null : [...new Set(found)];
  }

  /** None for what comes from outside the repo and opens no file of it. */
  #outside(load: Load): string[] | null {
    const { name } = load;
    if (!isHarmless(load)) return null;
    if (isNodes(name)) return [];
    const [first = "", second] = name.split("/");
    const { declared, renamed } = this.#names;
    return !renamed && declared.has(first.startsWith("@") ? `${first}/${second}` : first)
      ? []
      : null;
  }

  #at(path: string, asModule: boolean): string[] {
    const exact = this.#byPath.get(path) ?? [];
    const under = this.#under.get(path) ?? [];
    if (!asModule) return [...exact, ...under];
    const inside = (name: string) => (path ? `${path}/${name}` : name);
    const whole = this.#byPath.has(inside("package.json")) ? under : [];
    const index = this.#byStem.get(inside("index")) ?? [];
    return [...exact, ...(this.#byStem.get(stemOf(path)) ?? []), ...index, ...whole];
  }

  /**
   * The files that a text may name, wherever it is read from: by a file's own name, by a path without its
   * ending, or, unless `filesOnly`, by a folder they are in.
   */
  named(text: string, filesOnly = false): string[] {
    const all = [text, ...text.split(/[\s"'`=,;:()<>|&]+/)].flatMap(meant).map(fold);
    return [...new Set(all)].flatMap((one) => this.#named(one, filesOnly));
  }

  #named(text: string, filesOnly: boolean): string[] {
    const path = text.replace(/\/+$/, "").replace(/^(?:\.{0,2}\/)+/, "");
    if (!path || /^\.+$/.test(path)) return [];
    const star = path.search(/[*{[]/);
    if (star >= 0) return filesOnly ? [] : this.#matched(path, star);
    const byName = this.#byName.get(inFull(lastPart(path))) ?? [];
    const short = path.includes("/") ? this.#ending(stemOf(path)) : [];
    return [...byName, ...short, ...(filesOnly ? [] : this.#inFolder(path))];
  }

  #ending(stem: string): string[] {
    const found = this.#byStem.get(stem) ?? [];
    return found.length
      ? found
      : [...this.#byStem].flatMap(([one, paths]) => (one.endsWith(`/${stem}`) ? paths : []));
  }

  #inFolder(path: string): string[] {
    const alike = [...(this.#folders.get(lastPart(path)) ?? [])];
    const meantBy = alike.filter((one) => one === path || one.endsWith(`/${path}`));
    return meantBy.flatMap((one) => this.#under.get(one) ?? []);
  }

  /** What a pattern may match: all in the folder it starts with, else all with its ending. */
  #matched(path: string, star: number): string[] {
    const folder = folderOf(path.slice(0, star));
    if (folder) return this.#inFolder(folder);
    const [end] = /\.\w+$/.exec(path) ?? [];
    if (!end || !path.includes("*")) return [];
    return [...this.#byPath].flatMap(([one, paths]) => (one.endsWith(end) ? paths : []));
  }
}
