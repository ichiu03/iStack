// Something that can't be deleted, for the tests of deleting.
import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";

/** Makes what is in a folder impossible to delete, for root too; answers what undoes it, wherever it is now. */
export function lock(dir: string): (now?: string) => void {
  if (process.getuid?.() !== 0) {
    chmodSync(dir, 0o500);
    return (now = dir) => chmodSync(now, 0o700);
  }
  execFileSync("chattr", ["+i", dir]);
  return (now = dir) => void execFileSync("chattr", ["-i", now]);
}
