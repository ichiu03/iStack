// Whether a part of the window can be read as it is on screen: a picture, contrast, and nothing cut off.
import { FITS, legible, misfits } from "./checks.ts";
import { expect, type Shown } from "./window.ts";

/** Takes the picture first, so one that doesn't fit shows how. */
export async function readable(s: Shown, where: string): Promise<void> {
  await s.shoot(where);
  await legible(s.page, where);
  expect(await misfits(s.page), where).toEqual(FITS);
}
