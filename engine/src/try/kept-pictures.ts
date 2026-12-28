// The pictures that show how a finished ticket's lines were checked, kept beside the ticket store: never on
// GitHub, whose readers are anyone. A folder for each pull request's last check, in all no more than
// MOST_KEPT: beyond that the oldest go. The words of a check are the review's own, and stay.
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { EvidencePage } from "../api.ts";
import { removeAll } from "../conductor/delete.ts";
import type { LinePicture } from "../review/check-pictures.ts";

export interface KeptFor {
  /** The ticket store, which they are kept beside. */
  ticketsFile: string;
  repo: string;
  pr: number;
}

const MOST_KEPT = 300 * 2 ** 20;

export const proofsFolder = ({ ticketsFile }: Pick<KeptFor, "ticketsFile">) =>
  join(dirname(ticketsFile), "proofs");
const folderOf = (kept: KeptFor) => join(proofsFolder(kept), kept.repo, `pr-${kept.pr}.pictures`);

/** Something kept: a pull request's pictures, or its page (finished.ts), which holds GitHub's own. */
interface Held {
  path: string;
  bytes: number;
  at: number;
}

async function held(proofs: string): Promise<Held[]> {
  const all = await readdir(proofs, { recursive: true, withFileTypes: true });
  const files = all.filter((one) => one.isFile() && /^pr-\d+\.json$|\.png$/.test(one.name));
  const sizes = files.map(async ({ parentPath, name }) => {
    const { size, mtimeMs } = await stat(join(parentPath, name));
    const path = name.endsWith(".png") ? parentPath : join(parentPath, name);
    return { path, bytes: size, at: mtimeMs };
  });
  return [...Map.groupBy(await Promise.all(sizes), ({ path }) => path)].map(([path, some]) => ({
    ...{ path, bytes: some.reduce((sum, { bytes }) => sum + bytes, 0) },
    at: Math.max(...some.map(({ at }) => at)),
  }));
}

/** Swaps a file in whole. */
export async function swapIn(file: string, text: string): Promise<void> {
  const next = `${file}.${process.pid}`;
  await writeFile(next, text, { mode: 0o600 });
  await rename(next, file);
}

/** A kept page, without its pictures: what they showed is still said. */
async function withoutPictures(file: string): Promise<void> {
  const page = JSON.parse(await readFile(file, "utf8")) as EvidencePage;
  for (const proof of page.criteria.flatMap((one) => one.proof)) delete proof.picture;
  await swapIn(file, JSON.stringify(page));
}

/** Has the oldest go until what is kept comes to `most`; never `just`, which was kept now. */
async function tidy(proofs: string, just: string, most: number): Promise<void> {
  let left = most;
  for (const { path, bytes } of (await held(proofs)).sort((a, b) => b.at - a.at)) {
    left -= bytes;
    if (left >= 0 || path === just) continue;
    await (path.endsWith(".json") ? withoutPictures(path) : removeAll(path, { in: proofs }));
  }
}

/** Keeps the pictures of a pull request's check of `head`, in place of its last one's. Never throws. */
export async function keepPictures(
  kept: KeptFor & { head: string },
  pictures: LinePicture[],
  most = MOST_KEPT,
): Promise<void> {
  const folder = folderOf(kept);
  try {
    await removeAll(folder, { in: proofsFolder(kept) });
    if (!pictures.length) return;
    await mkdir(folder, { recursive: true, mode: 0o700 });
    for (const [at, { criterion, png }] of pictures.entries())
      await writeFile(join(folder, `${kept.head}-${criterion}-${at + 1}.png`), png, {
        mode: 0o600,
      });
    await tidy(proofsFolder(kept), folder, most);
  } catch (error) {
    const why = (error as Error).message;
    console.error(`istack engine: the pictures of PR #${kept.pr} not kept: ${why}`);
  }
}

/** Those kept of `head`, by line, as `data:` addresses. */
export async function picturesOf(kept: KeptFor, head: string): Promise<Map<string, string[]>> {
  const folder = folderOf(kept);
  const byLine = new Map<string, string[]>();
  const at = (name: string) => Number(/(\d+)\.png$/.exec(name)?.[1]);
  const names = (await readdir(folder).catch(() => [])).sort((a, b) => at(a) - at(b));
  for (const name of names) {
    const [, commit, line = ""] = /^([0-9a-f]{40})-(C\d+)-\d+\.png$/.exec(name) ?? [];
    if (commit !== head) continue;
    const png = await readFile(join(folder, name)).catch(() => null);
    const address = png && `data:image/png;base64,${png.toString("base64")}`;
    if (address) byLine.set(line, [...(byLine.get(line) ?? []), address]);
  }
  return byLine;
}
