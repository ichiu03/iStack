// GitHub, only through the `gh` command and the user's own login. Injected, so tests fake it.
import { execFile } from "node:child_process";
import { promisify } from "node:util";

/** Runs `gh` with these arguments and resolves to its stdout. */
export type Gh = (args: string[]) => Promise<string>;

/** How long one gh call may take before it is killed and fails. */
const GH_TIMEOUT_MS = 60_000;

/** The real `gh`, run in `cwd` (so it picks that folder's repo), or in the current folder. */
export function runGh(cwd?: string): Gh {
  return async (args) =>
    (await promisify(execFile)("gh", args, { cwd, timeout: GH_TIMEOUT_MS })).stdout;
}

export interface TicketLabels {
  type: string | null;
  risk: string | null;
  size: string | null;
}

/** A ticket's `type:`, `risk:` and `size:` labels, each null when missing. */
export function ticketLabels(labels: { name: string }[]): TicketLabels {
  const value = (prefix: string) =>
    labels.find((l) => l.name.startsWith(`${prefix}:`))?.name.slice(prefix.length + 1) ?? null;
  return { type: value("type"), risk: value("risk"), size: value("size") };
}
