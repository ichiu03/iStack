// Something that can't be deleted, for the tests of deleting.
import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";

/**
 * Makes what is in a folder impossible to delete; answers what undoes it, wherever it is now. For root and
 * on a Mac it can still be read; else nobody may enter it, as iStack gives itself the rights it lacks to a
 * folder it can enter or read.
 */
export function lock(dir: string): (now?: string) => void {
  const [file, on, off] =
    process.platform === "darwin" ? ["chflags", "uchg", "nouchg"] : ["chattr", "+i", "-i"];
  if (process.platform !== "darwin" && process.getuid?.() !== 0) {
    chmodSync(dir, 0);
    return (now = dir) => chmodSync(now, 0o700);
  }
  execFileSync(file, [on, dir]);
  return (now = dir) => void execFileSync(file, [off, now]);
}
