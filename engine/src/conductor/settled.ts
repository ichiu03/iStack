// What came of the merge a run was to settle, judged by git's own merge of the same two commits, tried
// again: which files still hold both sides, which are just as the merge left them, and which were changed by
// hand though git had merged them. See docs/architecture.md, "Settling a clash".
import { lines } from "../review/markdown.ts";
import {
  type Clone,
  filesOf,
  git,
  gitBytes,
  hardened,
  isIn,
  type Left,
  movedIn,
  SAFE,
  tryMerge,
} from "./isolation.ts";

/** A merge of `theirs` into `ours`, and `now`, a commit after it. All are in the mirror. */
export interface Settling {
  mirror: string;
  ours: string;
  theirs: string;
  now: string;
}

type Files = Map<string, string>;

/** A commit another is held against: its files, and which of them moved since, by their new names. */
interface Side {
  files: Files;
  moved: Map<string, string>;
}

/** Everything the merge is judged by. */
interface Read {
  /** From before both sides. */
  old: Side;
  ours: Side;
  theirs: Side;
  now: Files;
  /** As git's own merge leaves it. */
  left: Files;
  clashed: Map<string, Left | undefined>;
  text: (is: string | undefined) => Promise<string>;
  /** The sizes git's markers may have in these files, by any side's .gitattributes. */
  sizes: (paths: string[]) => Promise<Map<string, number[]>>;
}

type Run = (args: string[], input?: string) => Promise<string>;

/** Git's size for its markers when nothing else is set. */
const USUAL = 7;

/**
 * The sizes set for the paths in any of the commits: whoever settles a clash may write a size of its own.
 * Each with one more, which git takes where both sides moved a file.
 */
async function sizesIn(run: Run, commits: string[], paths: string[]) {
  const sizes = new Map(paths.map((path) => [path, [USUAL, USUAL + 1]]));
  const input = paths.map((path) => `${path}\0`).join("");
  for (const commit of paths.length ? commits : []) {
    const ask = ["check-attr", `--source=${commit}`, "-z", "--stdin", "conflict-marker-size"];
    const said = (await run(ask, input)).split("\0");
    for (let i = 0; i + 2 < said.length; i += 3) {
      const size = Number.parseInt(said[i + 2] ?? "", 10);
      if (size > 0) sizes.get(said[i] ?? "")?.push(size, size + 1);
    }
  }
  return sizes;
}

/** How the mirror is read: git in it, the files of a commit or tree with what moved until `to`, and a file. */
function mirrorOf(mirror: string, env: NodeJS.ProcessEnv) {
  const own = hardened(env);
  const g = (...args: string[]) => gitBytes(["-C", mirror, ...SAFE, ...args], own);
  const run: Run = async (args, input) =>
    (await gitBytes(["-C", mirror, ...SAFE, ...args], own, 120_000, input)).toString("utf8");
  const sideOf = async (at: string, to: string): Promise<Side> => ({
    files: await filesOf(mirror, at, env),
    moved: await movedIn(g, at, to),
  });
  const text = async (is: string | undefined) => {
    const [, type, name = ""] = is?.split(" ") ?? [];
    return type === "blob" ? (await g("cat-file", "blob", name)).toString("latin1") : "";
  };
  return { run, sideOf, text };
}

/** The merge tried again: the commit from before both sides, the tree it leaves, and what clashed. */
async function again({ mirror, ours, theirs }: Settling, run: Run, env: NodeJS.ProcessEnv) {
  const old = (await run(["merge-base", ours, theirs])).trim();
  const { tree, files } = await tryMerge(mirror, ours, theirs, env);
  return { old, tree, clashed: new Map(files.map(({ file, left }) => [file, left])) };
}

async function read(merge: Settling, env: NodeJS.ProcessEnv): Promise<Read> {
  const { mirror, ours, theirs, now } = merge;
  const { run, sideOf, text } = mirrorOf(mirror, env);
  const { old, tree, clashed } = await again(merge, run, env);
  return {
    ...{ old: await sideOf(old, now), ours: await sideOf(ours, now) },
    ...{ theirs: await sideOf(theirs, now), now: await filesOf(mirror, now, env) },
    ...{ left: await filesOf(mirror, tree, env), clashed, text },
    sizes: (paths) => sizesIn(run, [ours, theirs, now], paths),
  };
}

/** What a file is called on a side: a file that moved is held against the one it was, and no other. */
const nameOn = ({ files, moved }: Side, path: string) =>
  files.has(path) ? path : (moved.get(path) ?? path);

const linesOf = (text: string) => text.split(/\r?\n/);

/** Git's markers in a text, but for `=======` alone, which can be a heading's line. */
const markersIn = (text: string, size: number) =>
  text.match(new RegExp(`^(?:<{${size},}|\\|{${size},}|>{${size},})(?: .*)?$`, "gm")) ?? [];

/** How many lines of a text are git's marker between the two sides, and nothing else. */
const betweenIn = (text: string, sizes: number[]) =>
  linesOf(text).filter((line) => /^=+$/.test(line) && sizes.includes(line.length)).length;

/** The files that differ from both sides, which are all that can hold what neither had. */
const madeNew = ({ now, ours, theirs }: Read) =>
  [...now]
    .filter(([path, is]) => is !== ours.files.get(path) && is !== theirs.files.get(path))
    .map(([path]) => path);

/** Why a file isn't settled, by what git's merge put in it and neither side had; or null. */
async function heldIn(files: Read, path: string, sizes: number[]): Promise<string | null> {
  const { old, ours, theirs, now, left, clashed, text } = files;
  const [mine, others] = [nameOn(ours, path), nameOn(theirs, path)];
  const is = now.get(path);
  const [here, one, other] = [
    await text(is),
    await text(ours.files.get(mine)),
    await text(theirs.files.get(others)),
  ];
  const size = Math.min(...sizes);
  const had = new Set([one, other].flatMap((side) => markersIn(side, size)));
  const clash = [path, mine, others].find((name) => clashed.has(name));
  const untouched = clash === path && !clashed.get(path) && is === left.get(path);
  if (untouched || markersIn(here, size).some((line) => !had.has(line)))
    return `${path} still holds both sides`;
  if (clash === undefined) return null;
  const before = [path, mine, others].map((name) => old.files.get(nameOn(old, name)));
  const was = betweenIn(await text(before.find((one) => one !== undefined)), sizes);
  const [ownLines, theirLines] = [betweenIn(one, sizes), betweenIn(other, sizes)];
  // Each side may have added headings of its own, and both may stay.
  const most = Math.max(ownLines, theirLines, ownLines + theirLines - was);
  return betweenIn(here, sizes) > most ? `${path} still holds git's ======= line` : null;
}

/** A file's content alone, not its kind or whether it can be run. */
const contentOf = (is: string | undefined) => is?.split(" ")[2];

/** A file handed in just as the merge left it: `as` is where, as it may have been moved. */
export interface Kept {
  file: string;
  as: string;
  left: Left;
}

/** Where a file is just as the merge left it, at its own place or a new one; null when nowhere. */
function leftAt({ ours, theirs, left, now }: Leaving, file: string): string | null {
  const is = contentOf(left.get(file));
  if (is === undefined) return null;
  const here = contentOf(now.get(file));
  if (here === is) return file;
  const sides = [ours, theirs].map(({ files }) => contentOf(files.get(file)));
  if (here !== undefined && sides.includes(here)) return null; // both versions are there, whole
  const at = [...now].find(
    ([path, one]) => contentOf(one) === is && contentOf(left.get(path)) !== is,
  );
  return at?.[0] ?? null;
}

type Leaving = Pick<Read, "ours" | "theirs" | "left" | "now" | "clashed">;

/** The files with none of git's markers that are just as the merge left them. */
const asLeft = (files: Leaving) =>
  Array.from(files.clashed).flatMap(([file, left]): Kept[] => {
    const as = left ? leftAt(files, file) : null;
    return left && as !== null ? [{ file, as, left }] : [];
  });

/** The text without what a public one has after each `@`, so that nobody is messaged (public-text.ts). */
const asWritten = (text: string) => text.replaceAll("\u200b", "");

/** What a PR's body says on why a file is as it was left, but for what is in a comment, code or a quote. */
function reasonsIn(body: string, file: string): string[] {
  const name = asWritten(file).replace(/[^\w\s]/g, "\\$&");
  const start = `^ {0,3}(?:[-*+] +)?[*_\`]*kept[*_\`]* +[*_\`]*${name}[*_\`]*:[*_\`]*(.*)$`;
  const said = lines(asWritten(body)).map(
    (line) => new RegExp(start, "i").exec(line)?.[1]?.trim() ?? "",
  );
  return said.filter((why) => (why.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3);
}

/**
 * Why a file is handed in as the merge left it, by a line anyone sees in the PR's `body`, `Kept <file>:
 * <why>` by its old name or its new, that isn't in the one from `before` the run; null when it doesn't say.
 */
export function whyKept(
  { body, before }: { body: string; before: string },
  { file, as }: Pick<Kept, "file" | "as">,
): string | null {
  const reasons = (text: string) => [...reasonsIn(text, as), ...reasonsIn(text, file)];
  const said = new Set(reasons(before));
  return reasons(body).findLast((why) => !said.has(why)) ?? null;
}

const leftAs = ({ file, as }: Kept) =>
  `${file} is as the merge left it${as === file ? "" : `, now as ${as}`}`;

/**
 * Refuses the work of a run that was to settle a clash and didn't: it lacks the newest base, still holds
 * the markers of its merge, or has a file with none just as the merge left it, one side's change dropped,
 * with no word in its PR's body on why.
 */
export async function checkSettled(
  { mirror, base, merged }: Clone,
  tip: string,
  said: { body: string; before: string },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  if (!merged) return;
  const refuse = (what: string) => {
    throw new Error(`it didn't settle the clash: ${what}`);
  };
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], hardened(env));
  if (!(await isIn(g, merged, tip))) refuse("the newest changes aren't in its work");
  const files = await read({ mirror, ours: base, theirs: merged, now: tip }, env);
  const made = madeNew(files);
  const names = made.flatMap((path) => [
    path,
    nameOn(files.ours, path),
    nameOn(files.theirs, path),
  ]);
  const sizes = await files.sizes([...new Set(names)]);
  for (const path of made) {
    const all = [path, nameOn(files.ours, path), nameOn(files.theirs, path)];
    const held = await heldIn(
      files,
      path,
      all.flatMap((one) => sizes.get(one) ?? []),
    );
    if (held) refuse(held);
  }
  const kept = asLeft(files).find((one) => whyKept(said, one) === null);
  if (kept) refuse(`${leftAs(kept)}, and its PR doesn't say why`);
}

/** A file that git merged by itself and that is another in the merge commit, or since. */
export interface ByHand {
  file: string;
  /** Whether that takes back something the others changed in it. */
  undoes: boolean;
  /** Whether the merge commit still had it as git merged it, so a later one did. */
  later: boolean;
}

/** The lines of a text that say something, that another lacks. */
function lacking(text: string, other: string): string[] {
  const had = new Map<string, number>();
  for (const line of linesOf(other)) had.set(line, (had.get(line) ?? 0) + 1);
  return linesOf(text).filter((line) => {
    const left = had.get(line) ?? 0;
    had.set(line, left - 1);
    return left <= 0 && /[\p{L}\p{N}]/u.test(line);
  });
}

/** A merge and what became of it: its sides by what moved until git's own merge of them. */
interface Since extends Omit<Leaving, "now" | "clashed"> {
  old: Side;
  /** The work as it is now, and where what git's merge left has moved to in it. */
  last: Side;
  /** The newest of the others' files that the work holds. */
  newest: Files;
  text: Read["text"];
}

/**
 * Whether the work lacks a line others added to a file, or has one again that they took out, as the newest
 * of theirs still has it: what they took back themselves is no loss.
 */
async function takesBack(all: Since, path: string): Promise<boolean> {
  const { old, ours, theirs, left, last, newest, text } = all;
  const [before, mine, side] = [old, ours, theirs].map((one) => one.files.get(nameOn(one, path)));
  const is = last.files.get(nameOn(last, path));
  const latest = newest.get(nameOn(theirs, path));
  if (side === before || is === latest) return false; // they didn't change it, or it is as they have it
  if (is === mine) return true;
  const [was, others, merged, here, now] = [
    await text(before),
    await text(side),
    await text(left.get(path)),
    await text(is),
    new Set(linesOf(await text(latest))),
  ];
  const [added, gone] = [new Set(lacking(others, was)), new Set(lacking(was, others))];
  return (
    lacking(merged, here).some((line) => added.has(line) && now.has(line)) ||
    lacking(here, merged).some((line) => gone.has(line) && !now.has(line))
  );
}

/**
 * What a reviewer should know of a merge, `now` being its commit, besides the files that clashed, by what is
 * in the work's last commit, `head`: those just as git left them, those changed by hand in the merge though
 * they didn't clash, and those where a later commit takes others' work back. `newest` is the newest commit of
 * the others' that `head` holds.
 */
export async function lookedOver(
  merge: Settling,
  { head, newest }: { head: string; newest: string },
  env: NodeJS.ProcessEnv,
): Promise<{ kept: Kept[]; byHand: ByHand[] }> {
  const { mirror } = merge;
  const { run, sideOf, text } = mirrorOf(mirror, env);
  const { old, tree, clashed } = await again(merge, run, env);
  const moved = (await sideOf(tree, head)).moved;
  const all = {
    ...{ old: await sideOf(old, tree), ours: await sideOf(merge.ours, tree) },
    ...{ theirs: await sideOf(merge.theirs, tree), left: await filesOf(mirror, tree, env) },
    newest: await filesOf(mirror, newest, env),
    last: {
      files: await filesOf(mirror, head, env),
      moved: new Map(Array.from(moved, ([to, from]) => [from, to])),
    },
    text,
  };
  const now = await filesOf(mirror, merge.now, env);
  const { left, last } = all;
  const byHand: ByHand[] = [];
  for (const file of new Set([...left.keys(), ...now.keys(), ...last.files.keys()])) {
    if (clashed.has(file)) continue;
    const later = left.get(file) === now.get(file);
    if (later && left.get(file) === last.files.get(file)) continue;
    const undoes = await takesBack(all, file);
    if (undoes || !later) byHand.push({ file, undoes, later });
  }
  return { kept: asLeft({ ...all, clashed, now: last.files }), byHand };
}
