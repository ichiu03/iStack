// GitHub, only through the `gh` command and the user's own login. Injected, so tests fake it.
import { execFile } from "node:child_process";
import { delimiter } from "node:path";
import { promisify } from "node:util";

/** Runs `gh` with these arguments and resolves to its stdout; `signal` stops it, where it is heeded. */
export type Gh = (args: string[], signal?: AbortSignal) => Promise<string>;

/** How long one gh call may take before it is killed and fails. */
const GH_TIMEOUT_MS = 60_000;

/** Where Homebrew installs gh, on Apple silicon and Intel Macs. */
const GH_DIRS = ["/opt/homebrew/bin", "/usr/local/bin"];

/**
 * PATH with Homebrew's folders added after the rest. An app launched from Finder gets only the
 * system PATH, which has no gh in it.
 */
export function ghPath(path: string | undefined): string {
  const dirs = (path ?? "").split(delimiter).filter(Boolean);
  return [...dirs, ...GH_DIRS.filter((dir) => !dirs.includes(dir))].join(delimiter);
}

/** The real `gh`, found on PATH or in Homebrew's folders. Callers name the repo with `-R`. */
export function runGh(): Gh {
  const env = { ...process.env, PATH: ghPath(process.env.PATH) };
  return async (args, signal) =>
    (await promisify(execFile)("gh", args, { env, timeout: GH_TIMEOUT_MS, signal })).stdout;
}

/** This gh with `-R repo` on every call, so the folder gh runs in never matters. */
export function forRepo(gh: Gh, repo: string): Gh {
  return (args, signal) => gh([...args, "-R", repo], signal);
}

export interface TicketLabels {
  type: string | null;
  risk: string | null;
  size: string | null;
}

/** The value of the first `<prefix>:` label, e.g. "S" for `size:S`; null when there is none. */
export function labelValue(labels: { name: string }[], prefix: string): string | null {
  return labels.find((l) => l.name.startsWith(`${prefix}:`))?.name.slice(prefix.length + 1) ?? null;
}

/** A ticket's `type:`, `risk:` and `size:` labels, each null when missing. */
export function ticketLabels(labels: { name: string }[]): TicketLabels {
  const value = (prefix: string) => labelValue(labels, prefix);
  return { type: value("type"), risk: value("risk"), size: value("size") };
}
