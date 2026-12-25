// Runs the tests' tools where they see and can end no process but their own. Code that ends processes,
// broken, may end them all: on GitHub that took the runner with it, so its job said nothing more and
// was only given up on at its time limit (#127, whose clean-up ends what a tried app left running).
import { spawnSync } from "node:child_process";

/** A process space of its own, whose end ends all in it, as the same user, so Chromium's own
 * sandbox still works. */
const SPACE = [
  ...["--user", "--map-current-user", "--pid", "--fork"],
  ...["--kill-child", "--mount-proc", "--"],
];
/** The first process there has to clear away what others leave, which a tool doesn't. */
const FIRST = ["sh", "-c", '"$@"; exit $?', "sh"];

let can: boolean | undefined;

/** Whether this machine has that: a Mac doesn't, and a Linux may forbid it. */
export function hasOwnSpace(): boolean {
  can ??= process.platform === "linux" && spawnSync("unshare", [...SPACE, "true"]).status === 0;
  return can;
}

/** The command that runs `command` there, or as it is where there is no such thing. */
export const inOwnSpace = (command: string[]): string[] =>
  hasOwnSpace() ? ["unshare", ...SPACE, ...FIRST, ...command] : command;
