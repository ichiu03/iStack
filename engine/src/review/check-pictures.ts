// What a fresh agent's checks pictured, read out of its room before that goes: PNGs in the folder each run
// had for them (check-alone.ts), named after its check. The change's code ran there too, so nothing here is
// what a link leads to, nor anything but a picture. It may still be one the change put there: whatever a
// check prints of a picture it took, that code could print as well. So the window says so.
import { readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { readUntrusted } from "../conductor/isolation.ts";

/** One picture that shows how a line of the ticket came out. */
export interface LinePicture {
  /** `C1`, `C2`, ... */
  criterion: string;
  png: Buffer;
}

export const MOST_BYTES = 4 * 2 ** 20;
/** What all the pictures of one page may come to, so it still goes to the window at once. */
export const MOST_ON_PAGE = 24 * 2 ** 20;
/** The most a line shows. */
const MOST_OF_LINE = 4;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const isPng = (bytes: Buffer) => bytes.subarray(0, PNG.length).equals(PNG);

/** The pictures of check `id` on the new version, by name; none from a folder that isn't where it was. */
async function picturesOf(folder: string, id: string): Promise<Buffer[]> {
  const dir = join(folder, `${id}-after`);
  if ((await realpath(dir).catch(() => null)) !== dir) return [];
  const names = (await readdir(dir)).filter((name) => name.endsWith(".png")).sort();
  const found: Buffer[] = [];
  for (const name of names) {
    if (found.length === MOST_OF_LINE) break;
    const png = await readUntrusted(join(dir, name), MOST_BYTES).catch(() => null);
    if (png && isPng(png)) found.push(png);
  }
  return found;
}

/** The pictures of each of `checks`, for the line it is about, as many as one page takes. */
export async function linePictures(
  folder: string,
  checks: { id: string; criterion: string }[],
): Promise<LinePicture[]> {
  const all: LinePicture[] = [];
  let left = MOST_ON_PAGE;
  for (const { id, criterion } of checks) {
    for (const png of await picturesOf(folder, id)) {
      const its = all.filter((one) => one.criterion === criterion);
      if (its.length === MOST_OF_LINE || png.length > left) break;
      left -= png.length;
      all.push({ criterion, png });
    }
  }
  return all;
}

/** As many of `pictures`, in their order, as one page takes. */
export function onOnePage(pictures: LinePicture[]): LinePicture[] {
  let left = MOST_ON_PAGE;
  return pictures.filter(({ png }) => {
    const fits = png.length <= left;
    if (fits) left -= png.length;
    return fits;
  });
}
