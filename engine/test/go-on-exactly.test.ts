// A run's work comes back exactly as it was left (saveWork, isolation.ts; put-back.ts), whatever mix of files
// it is, and only in the ticket it is of, on the commit it was made from, and inside the clone. Real git on
// run clones; no agent runs.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { chmod, mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cloneState } from "../../test-support/killed-world.ts";
import {
  commitFiles,
  gitGiven,
  gitIn,
  type RunClone,
  runClone,
} from "../../test-support/run-clone.ts";
import type { Attempt } from "../src/api.ts";
import {
  bringSaved,
  type Clone,
  isolatedClone,
  savedRef,
  saveWork,
} from "../src/conductor/isolation.ts";
import { cantGoOn, putBack } from "../src/conductor/put-back.ts";
import type { SavePoint } from "../src/conductor/worker.ts";

const REPO = "owner/repo";
const env = process.env;
let x: RunClone;
let n = 1;
afterEach(() => x.close());

const places = () => ({
  ...{ mirrorsDir: join(x.dir, "mirrors"), workDir: join(x.dir, "work") },
  remote: () => x.origin,
});
const nothing = async () => "HEAD";

/** The next run's attempt and clone, starting where `point` says. */
async function nextClone(point: SavePoint): Promise<{ attempt: Attempt; clone: Clone }> {
  n += 1;
  const own = { attempt: n, branch: `istack/7/claude-code/${n}`, session: randomUUID() };
  const attempt = { ...x.attempt, ...own, worktree: join(x.dir, "work", `run-${n}`) } as Attempt;
  attempt.log = join(x.dir, "runs", `issue-7-${n}.log`);
  return { attempt, clone: await isolatedClone(places(), attempt, env, point) };
}

/** Saves a run's work and puts it back in the next run's clone. */
async function saveAndPutBack(clone: Clone, attempt: Attempt) {
  const saved = await saveWork(clone, attempt, env);
  const point = saved?.point as SavePoint;
  expect(saved).toMatchObject({ lost: null });
  expect(await cantGoOn(places(), attempt, point, env)).toBeNull();
  const next = await nextClone(point);
  await bringSaved(next.clone, attempt, env);
  await putBack(next.clone, point, env, nothing);
  return { ...next, saved, point };
}

/** Numbers from a seed (mulberry32), so that a mix that fails can be made again. */
function numbers(seed: number) {
  let a = seed;
  return (below: number): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

const FOLDERS = [
  "",
  "a",
  "a/b/c",
  "with space",
  "-dash",
  "ünï",
  "a\\b",
  "new\nline",
  ".hidden",
  ":(top)",
];
const NAMES = [
  "x",
  "é",
  " lead",
  "trail ",
  "-n",
  "*",
  "[x]",
  "tab\there",
  '"quoted"',
  "HEAD",
  "日本",
  ".keep",
];
const BYTES = [
  Buffer.alloc(0),
  Buffer.from("plain\n"),
  Buffer.from("no end"),
  Buffer.from("dos\r\nlines\r\n"),
  Buffer.from([0, 255, 128, 13, 10, 0]),
  Buffer.from("$Id$ ident\n"),
  Buffer.alloc(70_000, "long line "),
];

/** Changes the clone by chance: new, changed, deleted, renamed and made executable or not, some of it committed. */
async function mix(dir: string, pick: (below: number) => number) {
  const one = <T>(list: T[]) => list[pick(list.length)] as T;
  const path = () => join(dir, one(FOLDERS), `${one(NAMES)}${pick(4)}`);
  const folder = (of: string) => mkdir(dirname(of), { recursive: true });
  const write = async (to: string) => {
    await folder(to);
    await writeFile(to, one(BYTES));
  };
  const acts: ((file: string) => Promise<unknown>)[] = [
    () => write(path()),
    () => write(path()),
    write,
    (file) => rm(file),
    (file) => chmod(file, one([0o644, 0o755])),
    async (file) => {
      const to = path();
      await folder(to);
      await rename(file, to);
    },
    async () => {
      gitIn(dir, "add", "-A");
      gitIn(dir, "commit", "-qm", "A step", "--allow-empty");
    },
  ];
  for (let i = 0; i < 24; i += 1) {
    const tracked = gitIn(dir, "ls-files", "-z").split("\0").filter(Boolean);
    const there = tracked.map((file) => join(dir, file)).filter((file) => existsSync(file));
    await (there.length ? one(acts)(one(there)) : write(path()));
  }
}

/**
 * What is to come back. With `rules` that change bytes on their way out of git, a committed file is as git
 * gives it, not as it was typed: then only what is uncommitted is compared byte for byte.
 */
function asLeft(dir: string, rules: boolean) {
  const all = cloneState(dir);
  if (!rules) return all;
  const status = gitIn(dir, "status", "--porcelain", "-z", "--untracked-files=all", "--no-renames");
  const open = new Set(status.split("\0").map((line) => line.replace(/^.{0,2} /, "")));
  const files = Object.entries(all.files).filter(([path]) => open.has(path));
  return { ...all, files: Object.fromEntries(files) };
}

describe("a run's work", () => {
  it.each(Array.from({ length: 12 }, (_, seed) => seed + 1))(
    "comes back exactly, whatever it is a mix of: %i",
    async (seed) => {
      x = await runClone(REPO, "istack/7/claude-code/1");
      const pick = numbers(seed);
      // Rules that would change a file's bytes on its way into git and out again.
      const rules = seed % 2 === 1;
      if (rules)
        await writeFile(join(x.clone.dir, ".gitattributes"), "* text=auto ident eol=crlf\n");
      await mix(x.clone.dir, pick);
      const left = asLeft(x.clone.dir, rules);
      const first = await saveAndPutBack(x.clone, x.attempt);
      expect(asLeft(first.clone.dir, rules)).toEqual(left);
      // And once more, by a run that went on from it.
      await mix(first.clone.dir, pick);
      const more = asLeft(first.clone.dir, rules);
      const second = await saveAndPutBack(first.clone, first.attempt);
      expect(asLeft(second.clone.dir, rules)).toEqual(more);
    },
    60_000,
  );

  it("takes up no more of the disk when the same is saved again", async () => {
    x = await runClone(REPO, "istack/7/claude-code/1");
    x.attempt.started_at = "2026-12-25T08:00:00.000Z";
    await commitFiles(x.clone.dir, [["a.txt", "a\n"]]);
    await writeFile(join(x.clone.dir, "big.bin"), Buffer.alloc(1_000_000, randomUUID()));
    const disk = () =>
      gitIn(x.clone.mirror, "count-objects", "-v").replace(/^(warning|prune).*$/gm, "");
    const first = await saveWork(x.clone, x.attempt, env);
    const once = disk();
    for (let i = 0; i < 4; i += 1)
      expect((await saveWork(x.clone, x.attempt, env))?.saved).toBe(first?.saved);
    expect(disk()).toBe(once);
    const left = (await readdir(x.clone.mirror)).filter((name) => /^saving-/.test(name));
    expect(left).toEqual([]);
  });
});

describe("a save is put back", () => {
  /** A save's commit made by hand on top of `tip`, with an entry of `mode` at `path`. */
  function forged(tree: string): SavePoint {
    const { mirror, base } = x.clone;
    const commit = gitIn(mirror, "commit-tree", tree, "-p", base, "-m", "Forged");
    gitIn(mirror, "update-ref", savedRef(x.attempt), commit);
    return { commit, tip: base, base };
  }
  const blob = (text: string) => gitGiven(x.clone.mirror, text, "hash-object", "-w", "--stdin");
  /** A tree git itself would never write, as it is. */
  const tree = (...entries: [mode: string, name: string, id: string][]) => {
    const bytes = entries.map(([mode, name, id]) =>
      Buffer.concat([Buffer.from(`${mode} ${name}\0`), Buffer.from(id, "hex")]),
    );
    const args = [
      "-C",
      x.clone.mirror,
      "hash-object",
      "-t",
      "tree",
      "--literally",
      "-w",
      "--stdin",
    ];
    return execFileSync("git", args, { input: Buffer.concat(bytes) })
      .toString()
      .trim();
  };

  it("only when it is that run's, and holds what was noted", async () => {
    x = await runClone(REPO, "istack/7/claude-code/1");
    await commitFiles(x.clone.dir, [["a.txt", "a\n"]]);
    const saved = await saveWork(x.clone, x.attempt, env);
    const point = saved?.point as SavePoint;
    const other = "it isn't as it was noted";
    expect(await cantGoOn(places(), x.attempt, point, env)).toBeNull();
    expect(await cantGoOn(places(), { ...x.attempt, number: 8 }, point, env)).toBe(other);
    expect(await cantGoOn(places(), { ...x.attempt, attempt: 2 }, point, env)).toBe(other);
    const moved = { ...point, commit: point.base, tip: point.commit };
    expect(await cantGoOn(places(), x.attempt, moved, env)).toBe(other);
  });

  it("never through a link, one it brings or one that is there", async () => {
    x = await runClone(REPO, "istack/7/claude-code/1");
    const outside = join(x.dir, "outside");
    await mkdir(outside);
    const point = forged(tree(["120000", "way", blob(outside)]));
    expect(await cantGoOn(places(), x.attempt, point, env)).toBe(
      "it holds a link or another repository",
    );

    const through = forged(tree(["40000", "way", tree(["100644", "a.txt", blob("a\n")])]));
    const { clone } = await nextClone(through);
    symlinkSync(outside, join(clone.dir, "way"));
    await bringSaved(clone, x.attempt, env);
    await putBack(clone, through, env, nothing).catch(() => {});
    expect(await readdir(outside)).toEqual([]);
  });

  it.each([
    ["git's own folder", ".git"],
    ["git's own folder as a Mac or Windows knows it", ".GIT"],
    ["the folder above", ".."],
  ])("never into %s, and the clone is then as it was", async (_what, name) => {
    x = await runClone(REPO, "istack/7/claude-code/1");
    const inside = tree(["100755", "planted", blob("#!/bin/sh\n")]);
    const point = forged(tree(["40000", name, inside]));
    const { clone } = await nextClone(point);
    const [before, config] = [cloneState(clone.dir), readFileSync(join(clone.gitDir, "config"))];
    await bringSaved(clone, x.attempt, env).catch(() => {});
    await expect(putBack(clone, point, env, nothing)).rejects.toThrow();
    expect(existsSync(join(clone.dir, name, "planted"))).toBe(false);
    expect(cloneState(clone.dir)).toEqual(before);
    expect(readFileSync(join(clone.gitDir, "config"))).toEqual(config);
  });
});
