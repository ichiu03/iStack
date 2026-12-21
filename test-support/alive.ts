// Whether a process a test stopped (or left alone) is still running.
import { readFileSync } from "node:fs";

/**
 * Whether `pid` is a running process of ours. A zombie (dead, its exit status not yet collected
 * by its parent) counts as dead: `kill(pid, 0)` still succeeds on one, and an orphan's zombie
 * lasts until init reaps it, which a cloud sandbox's init does only every couple of seconds. On
 * Linux the state comes from `/proc/<pid>/stat`; elsewhere (macOS, whose launchd reaps orphans at
 * once) only the signal check is made.
 */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false; // ESRCH (gone) or EPERM (not ours)
  }
  return process.platform !== "linux" || !["Z", "X"].includes(linuxState(pid));
}

/** The one-letter state in `/proc/<pid>/stat`, after the command name (which may hold `)`). */
function linuxState(pid: number): string {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return stat.slice(stat.lastIndexOf(")") + 2, stat.lastIndexOf(")") + 3);
  } catch {
    return "X"; // gone since the signal check
  }
}
