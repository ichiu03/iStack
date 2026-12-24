// The pictures on the page: PNGs GitHub's checks took while testing the pull request's commit, as
// bytes to put in the page itself. File names are untrusted, and so are the bytes: only regular
// files that start like a PNG are used.
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { LOOKS } from "../api.ts";
import type { Gh } from "../gh.ts";
import { type PrFacts, withScreenshots } from "../review/facts.ts";
import type { Notes } from "./notes.ts";

export interface Picture {
  file: string;
  /** What the notes say it shows; null when nobody said. */
  shows: string | null;
  png: Buffer;
}

/** The pictures, or in plain words why there are none. */
export type Pictures = { pictures: Picture[]; missing: null } | { pictures: []; missing: string };

export const MOST_PICTURES = 4;
const MOST_BYTES = 4 * 2 ** 20;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** The look the sample app opens in, so its pictures match what the user then sees. */
export const TRY_LOOK = "midnight";

const baseName = (path: string) => path.split("/").at(-1) ?? path;
/** A picture's name without the look it was taken in: the same view in each look is one picture. */
const viewName = (path: string) =>
  LOOKS.reduce((name, look) => name.replace(`${look}-`, ""), baseName(path));

const inLook = (file: string) => (file.includes(TRY_LOOK) ? 0 : 1);
/** Pictures in TRY_LOOK first, so of the same view in each look, that one is found. */
const byLook = (files: string[]) =>
  files.toSorted((a, b) => inLook(a) - inLook(b) || a.localeCompare(b));

/** One picture per view, in TRY_LOOK where there is one; those the PR names come first. */
function chosen(files: string[], prBody: string): string[] {
  const named = (file: string) => (prBody.includes(baseName(file)) ? 0 : 1);
  const views = new Map<string, string>();
  for (const file of files) {
    if (!views.has(viewName(file))) views.set(viewName(file), file);
  }
  return [...views.values()].sort((a, b) => named(a) - named(b));
}

/** The files to show, best first: the notes' own picks when they have any. */
function wanted(files: string[], prBody: string, notes: Notes) {
  if (notes.pictures.length === 0)
    return chosen(files, prBody).map((file) => ({ file, shows: null }));
  return notes.pictures.flatMap(({ file, shows }) => {
    const found = files.find((one) => one === file || baseName(one) === file);
    return found ? [{ file: found, shows }] : [];
  });
}

async function readPng(path: string): Promise<Buffer | null> {
  const info = await lstat(path);
  if (!info.isFile() || info.size > MOST_BYTES) return null;
  const bytes = await readFile(path);
  return bytes.subarray(0, PNG.length).equals(PNG) ? bytes : null;
}

/** What all the pictures of one page may come to, so it still goes to the window at once. */
const MOST_ON_PAGE = 24 * 2 ** 20;

/** The file of this name, wherever it is among `files`. */
const fileOf = (files: string[], name: string) =>
  files.find((one) => one === name) ?? files.find((one) => baseName(one) === baseName(name));

/** Those of `names` that CI run `run` kept a picture of, each as a `data:` address. */
export async function provenPictures(gh: Gh, repo: string, run: number, names: string[]) {
  const found = new Map<string, string>();
  await withScreenshots(gh, repo, run, async ({ files }, dir) => {
    let left = MOST_ON_PAGE;
    for (const name of names) {
      const file = fileOf(files, name);
      const png = file && (await readPng(join(dir, file)));
      if (!png || png.length > left) continue;
      left -= png.length;
      found.set(name, `data:image/png;base64,${png.toString("base64")}`);
    }
  });
  return found;
}

const none = (missing: string): Pictures => ({ pictures: [], missing });

export async function readPictures(gh: Gh, facts: PrFacts, notes: Notes): Promise<Pictures> {
  if (!facts.run) return none("GitHub's checks haven't run on this version, so they took none.");
  const read = await withScreenshots(gh, facts.repo, facts.run.id, async ({ files }, dir) => {
    const pngs = files.filter((file) => /\.png$/i.test(file));
    const pictures: Picture[] = [];
    for (const { file, shows } of wanted(byLook(pngs), facts.body, notes)) {
      if (pictures.length === MOST_PICTURES) break;
      const png = await readPng(join(dir, file));
      if (png) pictures.push({ file, shows, png });
    }
    return pictures;
  });
  if (!Array.isArray(read)) return none(`GitHub has none to show: ${read.error}.`);
  if (read.length > 0) return { pictures: read, missing: null };
  return none(
    notes.pictures.length > 0
      ? "The ones the notes name aren't among those GitHub kept."
      : "GitHub's checks kept no usable picture of this version.",
  );
}
