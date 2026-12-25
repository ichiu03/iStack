// GitHub, only through the `gh` command and the user's own login. Injected, so tests fake it.
import { execFile } from "node:child_process";
import { delimiter } from "node:path";
import { promisify } from "node:util";

/**
 * Runs `gh` with these arguments and resolves to its stdout; `signal` stops it and `started` gets its
 * pid, where they are heeded.
 */
export type Gh = (
  args: string[],
  signal?: AbortSignal,
  started?: (pid: number) => void,
) => Promise<string>;

/** How long one gh call may take before it is killed and fails. */
const GH_TIMEOUT_MS = 60_000;
/** The most one gh call may print. Node's own limit, 1 MB, is about 150 issues with their bodies. */
const GH_MOST_BYTES = 64 * 1024 * 1024;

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
  const limits = { env, timeout: GH_TIMEOUT_MS, maxBuffer: GH_MOST_BYTES };
  return async (args, signal, started) => {
    const run = promisify(execFile)("gh", args, { ...limits, signal });
    try {
      if (run.child.pid) started?.(run.child.pid);
    } catch (error) {
      run.catch(() => {}); // `error` says why
      run.child.kill("SIGKILL");
      throw error;
    }
    return (await run).stdout;
  };
}

/** This gh with `-R repo` on every call, so the folder gh runs in never matters. */
export function forRepo(gh: Gh, repo: string): Gh {
  return (args, ...rest) => gh([...args, "-R", repo], ...rest);
}

/** Every page of a list GitHub gives. */
export const listed = async <T>(gh: Gh, path: string): Promise<T[]> =>
  (JSON.parse(await gh(["api", "--paginate", "--slurp", `${path}?per_page=100`])) as T[][]).flat();

export interface TicketLabels {
  type: string | null;
  risk: string | null;
  size: string | null;
}

/** The value of the first `<prefix>:` label, e.g. "S" for `size:S`; null when there is none. */
export function labelValue(labels: { name: string }[], prefix: string): string | null {
  return labels.find((l) => l.name.startsWith(`${prefix}:`))?.name.slice(prefix.length + 1) ?? null;
}

/** Least first; a word iStack doesn't know waits for the user as high does, so it counts above medium. */
const RISKS = ["low", "medium", null, "high"];
const rankOf = (risk: string) => RISKS.indexOf(RISKS.includes(risk) ? risk : null);

const RISK_LABEL = /^\s*risk\s*:(.*)$/is;

/** A ticket's risk: the highest of its `risk:` labels, in any spelling, whatever order GitHub lists them in. */
function riskLabel(labels: { name: string }[]): string | null {
  const all = labels.flatMap(({ name }) => RISK_LABEL.exec(name)?.[1]?.trim().toLowerCase() ?? []);
  return all.sort((a, b) => rankOf(b) - rankOf(a))[0] ?? null;
}

/** A ticket's `type:`, `risk:` and `size:` labels, each null when missing. */
export function ticketLabels(labels: { name: string }[]): TicketLabels {
  const value = (prefix: string) => labelValue(labels, prefix);
  return { type: value("type"), risk: riskLabel(labels), size: value("size") };
}
