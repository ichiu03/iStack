// Whether what the default branch gained could affect a change, by plain rules over git's own objects and
// no model: they changed the same file, one side changed a file that reaches everything, or a file one
// side changed uses one the other changed, directly or through others. What these rules can't read counts
// as affecting it. See docs/architecture.md, "Checked against the newest code".
import { plain } from "../review/plain.ts";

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
  /** The text of files it has; null for one that can't be read as text. */
  read: (paths: string[]) => Promise<Map<string, string | null>>;
}

/** Text for people, pictures and fonts: they use no other file, though code may use them. */
const INERT =
  /\.(?:md|txt|png|jpe?g|gif|webp|avif|bmp|ico|icns|svg|pdf|log|woff2?|ttf|otf|eot|mp[34]|webm)$/i;
const SCRIPT = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
/** Languages that name the files they use in full. */
const NAMES_IN_FULL =
  /(?:^|\/)\.[^./]+$|\.(?:sh|bash|zsh|css|scss|less|html?|jsonc?|jsonl|ya?ml|toml|xml|plist|sql|graphql|csv)$/i;

/** Settings, packages and CI: what they change is felt in every file. */
const REACHES_ALL = [
  /^[^/]+$/, // what lies at the top of a repo sets it up
  /(?:^|\/)(?:package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|bun\.lockb?)$/i,
  /(?:^|\/)(?:[tj]sconfig[^/]*\.json|[^/]+\.config\.[^/]+|\.npmrc|\.node-version|\.nvmrc|\.tool-versions|\.env[^/]*)$/i,
  /^(?:\.github|\.circleci|\.husky|ci)\//i,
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

/** Whether nobody here can say what a changed file uses. */
const unreadable = ({ path, odd }: Touched): boolean =>
  odd || !(INERT.test(path) || SCRIPT.test(path) || NAMES_IN_FULL.test(path));

const fold = (name: string) => name.normalize("NFC").toLowerCase();
const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** A script's name in full, one for all the ways its ending may be written: `./a.js` may be `a.ts`. */
const inFull = (name: string) => fold(name).replace(/\.[cm]?[jt]sx?$/, ".js");

/** What a file may be called where it is used: by its name, and in a path without its ending. */
function calledBy(path: string): string[] {
  const folders = path.split("/").slice(0, -1);
  const name = lastPart(path);
  const short = fold(name).replace(/(?:\.d)?\.[^.]+$/, "");
  // A folder's own name stands for its index, and for its package.
  const whole = /^(?:index|main|mod)$/.test(short) || name === "package.json";
  return [inFull(name), ...[short, ...(whole ? folders.map(fold) : [])].map((one) => `/${one}`)];
}

/** Lines that are only a comment, in which code is often named and never used. */
const COMMENTS = /^[ \t]*(?:\/\/|\*[ /]|\*$|\/\*(?!.*\*\/[ \t]*\S)).*$/gm;
const HASH_COMMENTS = /^[ \t]*#(?!!).*$/gm;
const uncommented = (path: string, text: string) => {
  if (SCRIPT.test(path)) return text.replace(COMMENTS, "");
  return /\.(?:sh|bash|zsh|ya?ml|toml)$/i.test(path) ? text.replace(HASH_COMMENTS, "") : text;
};

/** Every name in a text that could be a file's, as `calledBy` writes them. */
function namesIn(text: string): Set<string> {
  const names = new Set<string>();
  for (const [word] of text.matchAll(/[\w.@$[\]-]*[\w\])-]\.\w+/g)) names.add(inFull(word));
  for (const [, quoted = ""] of text.matchAll(/["'`]([^"'`\s]*\/[^"'`\s]*)["'`]/g))
    names.add(`/${fold(lastPart(quoted.replace(/\/+$/, "")))}`);
  return names;
}

/** Whether a script loads a file whose name is only known as it runs. */
const LOADS_UNNAMED =
  /\b(?:import|require)\s{0,9}\(\s{0,99}(?:[^\s"'`)]|`[^`]{0,500}\$\{)|\bimport\.meta\.glob\b/;

/** The names a file may be used by, each with the files it stands for. */
function callable(paths: Iterable<string>): Map<string, string[]> {
  const called = new Map<string, string[]>();
  for (const path of paths)
    for (const name of calledBy(path)) called.set(name, [...(called.get(name) ?? []), path]);
  return called;
}

/** What a file uses, by the names in its text; null when that can't be told. */
function usedBy(path: string, text: string | null, called: Map<string, string[]>): string[] | null {
  if (text === null || !(SCRIPT.test(path) || NAMES_IN_FULL.test(path))) return null;
  const code = uncommented(path, text);
  if (SCRIPT.test(path) && LOADS_UNNAMED.test(code)) return null;
  return [...namesIn(code)].flatMap((name) => called.get(name) ?? []);
}

/** A changed file (`user`), and what it uses that the other side changed: null when it can't be told. */
interface Use {
  user: string;
  used: string | null;
}

/** The first use of one of `others` by one of `from`, directly or through files nobody changed; or null. */
async function uses(
  { files, read }: Side,
  from: string[],
  others: Set<string>,
): Promise<Use | null> {
  const called = callable(new Set([...files, ...others]));
  /** Every file reached, with the changed one it was reached from. */
  const reached = new Map(from.map((path) => [path, path]));
  /** Looks into one file: the use it shows, or null after adding what it uses to what is reached. */
  const look = (path: string, text: string | null): Use | null => {
    const found = usedBy(path, text, called);
    if (!found) return { user: path, used: null };
    const user = reached.get(path) as string;
    const used = found.find((one) => others.has(one));
    for (const one of found) if (!reached.has(one)) reached.set(one, user);
    return used === undefined ? null : { user, used };
  };
  for (let done = 0; done < reached.size; ) {
    const wave = [...reached.keys()].slice(done);
    done += wave.length;
    for (const [path, text] of await read(wave.filter((one) => !INERT.test(one)))) {
      const use = look(path, text);
      if (use) return use;
    }
  }
  return null;
}

const named = (path: string) => plain(path, 120);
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
  const odd = [...mine.touched, ...gained.touched].find(unreadable);
  return odd ? cantTell(odd.path) : null;
}

const cantTell = (path: string) => `other changes, and iStack can't tell what ${named(path)} uses`;

/** Why what is in the files says so: one side uses what the other changed. */
async function byUse(mine: Side, gained: Side): Promise<string | null> {
  const ours = await uses(mine, left(mine), new Set(pathsOf(gained)));
  if (ours?.used) return `changes to ${named(ours.used)}, which ${named(ours.user)} here uses`;
  const theirs = ours ?? (await uses(gained, left(gained), new Set(pathsOf(mine))));
  if (!theirs) return null;
  return theirs.used === null
    ? cantTell(theirs.user)
    : `changes to ${named(theirs.user)}, which uses ${named(theirs.used)}`;
}

/**
 * Why what the default branch gained could affect the change, in words that go on from "it gained "; null
 * when it couldn't. Not looked for: a file neither changed that uses one from each side.
 */
export async function affects(mine: Side, gained: Side): Promise<string | null> {
  if (!mine.touched.length || !gained.touched.length) return null;
  return byName(mine, gained) ?? (await byUse(mine, gained));
}
