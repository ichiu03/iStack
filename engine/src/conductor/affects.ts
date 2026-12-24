// Whether what the default branch gained could affect a change, by plain rules over git's own objects and
// no model. It couldn't only when that is shown: no way leads from a file one side changed to one the other
// changed, and every way there is could be read to its end (affects-code.ts). All else counts as affecting
// it, so what these rules don't know costs a check and never lets one go. See docs/architecture.md,
// "Checked against the newest code".
import { plain } from "../review/plain.ts";
import { readScript, type Script } from "./affects-code.ts";
import { fold, namesOf, Places, SCRIPT, SETS_NAMES } from "./affects-places.ts";

/** A file as git lists it: `status` is git's letter, with a rename as a removed and an added file. */
export interface Touched {
  path: string;
  status: string;
  /** Not a plain file: a link, or another repo. */
  odd: boolean;
}

/** One side of the comparison: what it changed, and how to read its version of any file. */
export interface Side {
  touched: Touched[];
  /** Every file it has. */
  files: string[];
  /** The text of files it has; null for one that isn't plain text. */
  read: (paths: string[]) => Promise<Map<string, string | null>>;
}

/**
 * Text for people, pictures and fonts: they use no other file, though code may use them. The texts that tools
 * look for by those names are settings.
 */
const INERT =
  /^(?!.*(?:CMakeLists|requirements|constraints)[^/]*\.txt$).*\.(?:md|txt|png|jpe?g|gif|webp|avif|bmp|ico|icns|woff2?|ttf|otf|eot)$/i;
/** Beyond this many files a look through all of them would take too long. */
const MOST_LOOKED = 20_000;

/** Settings, packages and CI: what they change is felt in every file. */
const REACHES_ALL = [
  /^[^/]+$/, // what lies at the top of a repo sets it up
  /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?)$/i,
  /(?:^|\/)(?:[tj]sconfig[^/]*\.json|[^/]+\.config\.[^/]+|\.npmrc|\.node-version|\.nvmrc|\.tool-versions|\.env[^/]*)$/i,
  /^(?:\.github|\.circleci|\.husky|ci)\//i,
  /\.d\.(?:\w+\.)?[cm]?ts$/i, // its types may be everyone's
];
/** What tests share. A new one changes no test that doesn't name it, but for those run unnamed. */
const TEST_HELPERS =
  /(?:^|\/)(?:test-(?:support|helpers?|utils?)|fixtures|__fixtures__)\/|(?:^|\/)tests?\/(?:.*\/)?helpers?\b/i;
const RUN_UNNAMED = /(?:^|\/)(?:__mocks__\/|(?:global[-_.]?)?setup\.[^/]+$)/i;

const reachesAll = ({ path, status }: Touched): boolean =>
  !INERT.test(path) &&
  (REACHES_ALL.some((one) => one.test(path)) ||
    RUN_UNNAMED.test(path) ||
    (status !== "A" && TEST_HELPERS.test(path)));

const named = (path: string) => plain(path, 120);
const uses = (path: string) => `other changes, and iStack can't tell what ${named(path)} uses`;
const usedBy = (path: string) => `other changes, and iStack can't tell what uses ${named(path)}`;
const pathsOf = ({ touched }: Side) => touched.map(({ path }) => path);
/** What a side changed and still has: a removed file uses nothing, and who still names it shows from there. */
const left = ({ touched }: Side) =>
  touched.filter(({ status }) => status !== "D").map(({ path }) => path);

/** Why the files changed are enough to say so, whatever is in them. */
function byName(mine: Side, gained: Side): string | null {
  const ours = new Set(pathsOf(mine).map(fold));
  const both = pathsOf(gained).find((path) => ours.has(fold(path)));
  if (both !== undefined) return `changes to ${named(both)} too`;
  const shared = gained.touched.find(reachesAll);
  if (shared) return `changes to ${named(shared.path)}, which reaches everything`;
  const own = mine.touched.find(reachesAll);
  if (own)
    return `other changes, and this one changes ${named(own.path)}, which reaches everything`;
  const odd = [...mine.touched, ...gained.touched].find((one) => one.odd);
  return odd ? uses(odd.path) : null;
}

const isScript = (path: string) => SCRIPT.test(path);
/** Lines that are only a comment, in a language that marks them so. */
const HASHED = /\.(?:sh|bash|zsh|ya?ml|toml)$/i;
const uncommented = (path: string, text: string) =>
  HASHED.test(path) ? text.replace(/^[ \t]*#(?!!).*$/gm, "") : text;

/** What the texts of a file say, which may name others. */
const wordsOf = (path: string, text: string): string[] =>
  isScript(path) ? readScript(path, text).names : [uncommented(path, text)];

/** A look from the files one side changed along all they use, in its own version of the repo. */
class Way {
  readonly #side: Side;
  readonly #others: Set<string>;
  readonly #places: Places;
  /** Every file reached, with the changed one it was reached from. */
  readonly #reached: Map<string, string>;
  /** A use of one the other side changed, and a file nobody can tell the uses of. */
  found: { user: string; used: string } | null = null;
  unknown: string | null = null;

  constructor(side: Side, others: string[], places: Places) {
    this.#side = side;
    this.#others = new Set(others);
    this.#places = places;
    this.#reached = new Map(left(side).map((path) => [path, path]));
  }

  async walk(): Promise<this> {
    for (let done = 0; done < this.#reached.size && !this.found; ) {
      const wave = [...this.#reached.keys()].slice(done);
      done += wave.length;
      const texts = await this.#side.read(wave.filter((one) => !INERT.test(one)));
      for (const [path, text] of texts) this.#look(path, text);
    }
    return this;
  }

  #look(path: string, text: string | null): void {
    const used = text === null ? null : this.#usedBy(path, text);
    if (!used?.sure) this.unknown ??= path;
    for (const one of used?.files ?? []) {
      const user = this.#reached.get(path) as string;
      if (this.#others.has(one)) this.found ??= { user, used: one };
      if (!this.#reached.has(one)) this.#reached.set(one, user);
    }
  }

  #usedBy(path: string, text: string): { files: string[]; sure: boolean } {
    const byText = (words: string[]) => words.flatMap((one) => this.#places.named(one));
    if (!isScript(path)) return { files: byText(wordsOf(path, text)), sure: false };
    const { sure, loads, names, ambient }: Script = readScript(path, text);
    const asked = loads.map((one) => this.#places.asked(one, path));
    const isRead = sure && !asked.includes(null) && !(ambient && this.#reached.get(path) === path);
    return { files: [...asked.flatMap((one) => one ?? []), ...byText(names)], sure: isRead };
  }
}

/** Which file of either side, other than those they changed, names one of `paths`, and which one it names. */
async function namer(
  { files, read }: Side,
  paths: string[],
  { among, filesOnly = false }: { among: (path: string) => boolean; filesOnly?: boolean },
): Promise<{ user: string; used: string } | null> {
  if (!paths.length) return null;
  const places = new Places(paths);
  for (const [user, text] of await read(files.filter((path) => !INERT.test(path) && among(path)))) {
    for (const word of text === null ? [] : wordsOf(user, text)) {
      const [used] = places.named(word, filesOnly);
      if (used !== undefined) return { user, used };
    }
  }
  return null;
}

/** Why what is in the files says so: one side uses what the other changed, or nobody can tell. */
async function byUse(mine: Side, gained: Side): Promise<string | null> {
  const all = new Set([...mine.files, ...gained.files, ...pathsOf(mine), ...pathsOf(gained)]);
  if (all.size > MOST_LOOKED)
    return "other changes, and the repo is too big for iStack to look through";
  const settings = await mine.read(mine.files.filter((path) => SETS_NAMES.test(path)));
  const names = namesOf(settings);
  // A package kept in the repo is a file of it like any other.
  names.renamed ||= [...all].some((path) => /(?:^|\/)node_modules\//.test(path));
  const places = new Places(all, names);
  const ours = await new Way(mine, pathsOf(gained), places).walk();
  if (ours.found)
    return `changes to ${named(ours.found.used)}, which ${named(ours.found.user)} here uses`;
  const theirs = await new Way(gained, pathsOf(mine), places).walk();
  if (theirs.found)
    return `changes to ${named(theirs.found.user)}, which uses ${named(theirs.found.used)}`;
  const unknown = ours.unknown ?? theirs.unknown;
  return unknown === null ? await byOthers(mine, gained) : uses(unknown);
}

/** Why a file that neither side changed says so: it names a text, a picture or a script that one of them did. */
async function byOthers(mine: Side, gained: Side): Promise<string | null> {
  const changed = [...pathsOf(gained), ...pathsOf(mine)];
  const texts = changed.filter((path) => INERT.test(path));
  const kinds = changed.filter((path) => !INERT.test(path));
  const other = kinds.find((path) => !isScript(path)); // one that was taken away: the rest is known by now
  if (other) return usedBy(other);
  for (const side of [mine, gained]) {
    const text = await namer(side, texts, { among: () => true });
    if (text) return `changes to ${named(text.used)}, which ${named(text.user)} uses`;
    const among = (path: string) => !isScript(path) || SETS_NAMES.test(path);
    const run = await namer(side, kinds, { among, filesOnly: true });
    if (run) return usedBy(run.used);
  }
  return null;
}

/**
 * Why what the default branch gained could affect the change, in words that go on from "it gained "; null
 * when it couldn't. Not looked for: a script neither changed that uses one from each side.
 */
export async function affects(mine: Side, gained: Side): Promise<string | null> {
  if (!mine.touched.length || !gained.touched.length) return null;
  return byName(mine, gained) ?? (await byUse(mine, gained));
}
