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

/** One side as `now` is held against it: its files, and which of them moved since, by their new names. */
interface Side {
  files: Files;
  moved: Map<string, string>;
}

/** Everything the merge is judged by. */
interface Read {
  /** From before both sides. */
  old: Files;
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

/** The files that moved between two commits: their old names, by the new. */
async function moves(run: Run, from: string, to: string): Promise<Map<string, string>> {
  const how = ["-r", "-z", "-M", "--diff-filter=R", "--name-status"];
  const [...parts] = (await run(["diff-tree", ...how, from, to])).split("\0");
  const moved = new Map<string, string>();
  for (let i = 0; i + 2 < parts.length; i += 3) moved.set(parts[i + 2] ?? "", parts[i + 1] ?? "");
  return moved;
}

/** Git's size for its markers when nothing else is set. */
const USUAL = 7;

/** The sizes set for the paths in any of the commits: whoever settles a clash may write a size of its own. */
async function sizesIn(run: Run, commits: string[], paths: string[]) {
  const sizes = new Map(paths.map((path) => [path, [USUAL]]));
  const input = paths.map((path) => `${path}\0`).join("");
  for (const commit of paths.length ? commits : []) {
    const ask = ["check-attr", `--source=${commit}`, "-z", "--stdin", "conflict-marker-size"];
    const said = (await run(ask, input)).split("\0");
    for (let i = 0; i + 2 < said.length; i += 3) {
      const size = Number.parseInt(said[i + 2] ?? "", 10);
      if (size > 0) sizes.get(said[i] ?? "")?.push(size);
    }
  }
  return sizes;
}

async function read({ mirror, ...at }: Settling, env: NodeJS.ProcessEnv): Promise<Read> {
  const own = hardened(env);
  const run: Run = async (args, input) =>
    (await gitBytes(["-C", mirror, ...SAFE, ...args], own, 120_000, input)).toString("utf8");
  const old = (await run(["merge-base", at.ours, at.theirs])).trim();
  const { tree, files } = await tryMerge(mirror, at.ours, at.theirs, env);
  const all = [old, at.ours, at.theirs, at.now, tree].map((one) => filesOf(mirror, one, env));
  const [before, ours, theirs, now, left] = (await Promise.all(all)) as [
    ...[Files, Files, Files],
    ...[Files, Files],
  ];
  const text = async (is: string | undefined) => {
    const [, type, name = ""] = is?.split(" ") ?? [];
    if (type !== "blob") return "";
    const blob = await gitBytes(["-C", mirror, ...SAFE, "cat-file", "blob", name], own);
    return blob.toString("latin1");
  };
  return {
    ...{ old: before, now, left, text },
    ours: { files: ours, moved: await moves(run, at.ours, at.now) },
    theirs: { files: theirs, moved: await moves(run, at.theirs, at.now) },
    clashed: new Map(files.map(({ file, left: how }) => [file, how])),
    sizes: (paths) => sizesIn(run, [at.ours, at.theirs, at.now], paths),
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
  const was = betweenIn(await text(old.get(mine) ?? old.get(others)), sizes);
  const [ownLines, theirLines] = [betweenIn(one, sizes), betweenIn(other, sizes)];
  // Each side may have added headings of its own, and both may stay.
  const most = Math.max(ownLines, theirLines, ownLines + theirLines - was);
  return betweenIn(here, sizes) > most ? `${path} still holds git's ======= line` : null;
}

/** The files with none of git's markers that are just as the merge left them. */
const asLeft = ({ clashed, left, now }: Read) =>
  Array.from(clashed, ([file, how]) => ({ file, left: how })).filter(
    (one): one is Kept =>
      !!one.left && left.has(one.file) && left.get(one.file) === now.get(one.file),
  );

/** A file handed in just as the merge left it. */
export interface Kept {
  file: string;
  left: Left;
}

/** What a PR's body says on why a file is as it was left, but for what is in a comment, code or a quote. */
function reasonsIn(body: string, file: string): string[] {
  const name = file.replace(/[^\w\s]/g, "\\$&");
  const start = `^ {0,3}(?:[-*+] +)?[*_\`]*kept[*_\`]* +[*_\`]*${name}[*_\`]*:[*_\`]*(.*)$`;
  const said = lines(body).map((line) => new RegExp(start, "i").exec(line)?.[1]?.trim() ?? "");
  return said.filter((why) => (why.match(/[\p{L}\p{N}]+/gu) ?? []).length >= 3);
}

/**
 * Why a file is handed in as the merge left it, by a line anyone sees in the PR's `body`, `Kept <file>:
 * <why>`, that isn't in the one from `before` the run; null when it doesn't say.
 */
export function whyKept({ body, before }: { body: string; before: string }, file: string) {
  const said = new Set(reasonsIn(before, file));
  return reasonsIn(body, file).findLast((why) => !said.has(why)) ?? null;
}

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
  const kept = asLeft(files).find(({ file }) => whyKept(said, file) === null);
  if (kept) refuse(`${kept.file} is as the merge left it, and its PR doesn't say why`);
}

/** A file that git merged by itself and that is another in the merge commit. */
export interface ByHand {
  file: string;
  /** Whether that takes back something the others changed in it. */
  undoes: boolean;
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

/** Whether what was done by hand to a file takes back a line others added, or puts back one they took out. */
async function takesBack({ old, ours, theirs, left, now, text }: Read, path: string) {
  const [before, side] = [old.get(path), theirs.files.get(path)];
  if (side === before) return false; // they didn't change it
  if (now.get(path) === ours.files.get(path)) return true;
  const [was, others, merged, is] = [
    await text(before),
    await text(side),
    await text(left.get(path)),
    await text(now.get(path)),
  ];
  const [added, gone] = [new Set(lacking(others, was)), new Set(lacking(was, others))];
  return (
    lacking(merged, is).some((line) => added.has(line)) ||
    lacking(is, merged).some((line) => gone.has(line))
  );
}

/**
 * What a reviewer should know of a merge, `now` being its commit, besides the files that clashed: those
 * just as git left them, also in `head`, and those changed by hand though they didn't clash.
 */
export async function lookedOver(
  merge: Settling,
  head: string,
  env: NodeJS.ProcessEnv,
): Promise<{ kept: Kept[]; byHand: ByHand[] }> {
  const files = await read(merge, env);
  const { left, now, clashed } = files;
  const last = await filesOf(merge.mirror, head, env);
  const byHand: ByHand[] = [];
  for (const file of new Set([...left.keys(), ...now.keys()])) {
    if (clashed.has(file) || left.get(file) === now.get(file)) continue;
    byHand.push({ file, undoes: await takesBack(files, file) });
  }
  return { kept: asLeft({ ...files, now: last }), byHand };
}
