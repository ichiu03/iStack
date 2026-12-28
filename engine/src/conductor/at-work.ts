// The claudes this engine has at work, for sweep (claude-adapter.ts), which kills what holds a folder of
// a run that ended. Claude Code looks up every path it is told to deny, and reads through the folders among
// them as it starts, so it holds each for a moment. Those can be another run's (a benchmark's two arms deny
// each other's temp folders), and a sweep at that moment took a claude at work for a program left behind.
// They go by pid, which no run can claim: what a process's environment says of itself, one could.
import type { ChildProcess } from "node:child_process";

const working = new Set<number>();

/** Notes a claude just started as at work, until it ends; answers it. */
export function atWork<T extends ChildProcess>(child: T): T {
  const { pid } = child;
  if (pid === undefined) return child; // it never started
  working.add(pid);
  child.once("exit", () => working.delete(pid));
  return child;
}

/** The pids of the claudes at work. */
export const claudesAtWork = (): number[] => [...working];
