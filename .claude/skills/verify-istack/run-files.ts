// What every script here shares: where a practice run keeps its things, and the checks that keep all
// of them away from the user's own iStack (~/.istack, and the engine on its usual port).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { DEFAULT_PORT } from "../../../engine/src/api.ts";

/** The checkout this skill is in: the one whose app is launched. */
export const ROOT = resolve(import.meta.dirname, "../../..");
/** Every run's evidence, kept by git out of the repo (the folder holds its own .gitignore). */
export const RUNS = join(ROOT, ".verify");

export interface Run {
  name: string;
  /** Its pretend GitHub, store, settings and logs. Cleanup removes it. */
  temp: string;
  /** Pictures, the log of actions and the result page. Cleanup keeps it. */
  evidence: string;
  /** Where the host takes commands (drive.ts). */
  socket: string;
  /** Its engine's port. */
  port: number;
  /** The pid of host.ts, which holds the app. */
  host: number;
}

export function stop(why: string): never {
  console.error(why);
  process.exit(1);
}

const within = (path: string, folder: string) => path === folder || path.startsWith(folder + sep);
const real = (path: string): string =>
  existsSync(path)
    ? realpathSync(path)
    : join(real(dirname(path)), path.slice(dirname(path).length));

/** Throws when a run would use the user's own iStack. */
export function assertPractice({ temp, evidence, port }: Pick<Run, "temp" | "evidence" | "port">) {
  const own = real(join(homedir(), ".istack"));
  if ([temp, evidence].some((path) => within(real(path), own))) {
    throw new Error("Refused: that is the user's real ~/.istack.");
  }
  if (port === DEFAULT_PORT) throw new Error(`Refused: ${port} is the user's own engine's port.`);
  if (!/istack-run-/.test(temp)) throw new Error(`Refused: ${temp} isn't a practice folder.`);
}

/** The run called `name`, as launch.ts left it. */
export function readRun(name: string | undefined): Run {
  if (!name || !/^[\w-]+$/.test(name)) stop("Say which run: the name launch.ts printed.");
  const file = join(RUNS, name, "run.json");
  if (!existsSync(file)) stop(`There is no run called ${name}.`);
  const run = JSON.parse(readFileSync(file, "utf8")) as Run;
  assertPractice(run);
  return run;
}

const newest = (folder: string) =>
  Math.max(
    ...readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((one) => one.isFile())
      .map((one) => statSync(join(one.parentPath, one.name)).mtimeMs),
  );

/** Whether the build is there and as new as the code. */
export function isBuilt(): boolean {
  const built = join(ROOT, "dist");
  const sources = ["engine/src", "app/src"].map((folder) => newest(join(ROOT, folder)));
  return existsSync(built) && newest(built) >= Math.max(...sources);
}

/** The commands in a text, one a line: "quotes" keep words together, # starts a note. */
export const commandsIn = (text: string): string[][] =>
  text
    .split("\n")
    .filter((line) => line.trim() && !line.trim().startsWith("#"))
    .map((line) =>
      [...line.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, bare]) => quoted ?? bare ?? ""),
    );

/** What a command prints, or "" when it fails, as lsof and ps do when they find nothing. */
export function said(command: string, ...args: string[]): string {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

/** The pid listening on a port, when it has the run's own store open; else null. */
export function engineOf({ port, temp }: Run): number | null {
  const pid = Number(said("lsof", "-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN").split("\n")[0]);
  if (!pid) return null;
  return openFiles(pid).some((file) => file.startsWith(temp)) ? pid : null;
}

export const openFiles = (pid: number): string[] =>
  said("lsof", "-p", String(pid), "-Fn")
    .split("\n")
    .flatMap((line) => (line.startsWith("n/") ? [line.slice(1)] : []));

/** Whether the run's host is still that process, not another that got its number. */
export const hostRuns = (run: Run): boolean =>
  said("ps", "-ww", "-o", "command=", "-p", String(run.host)).includes(`host.ts ${run.name}`);

/** Everything the run did in the window, oldest first. */
export interface Action {
  at: string;
  line: string;
  ok: boolean;
  answer: string;
}

export function readActions(evidence: string): Action[] {
  const file = join(evidence, "actions.jsonl");
  if (!existsSync(file)) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
  return lines.map((line) => JSON.parse(line) as Action);
}
