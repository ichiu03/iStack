// What keeps a pull request's code, once the user runs it, from what is theirs: on a Mac every step
// that runs it goes through `sandbox-exec`, which denies it iStack's own settings, ledger and tickets,
// the places logins are kept, the engine that is running, other programs that could act for it, and
// writing anywhere but its own copy. It is no wall around the rest: the code can still read the
// user's other files and use the network, and `lockWords` says so. Only a Mac has this lock.
import { realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { enginePort, settingsPath } from "../api.ts";
import { claudeTemp, HOME_SECRETS } from "../conductor/claude-worker.ts";
import { storePath } from "../conductor/store.ts";
import { ledgerPath } from "../ledger/ledger.ts";

const RUNS = "This builds and runs code an agent wrote, on this Mac, as you.";

/** The one line the user reads before they run it: what they choose, and what it can't reach. */
export const lockWords = (platform: NodeJS.Platform = process.platform): string =>
  platform === "darwin"
    ? `${RUNS} It gets sample data and can't reach your iStack settings, ledger, tickets or logins, but it could read your other files.`
    : `${RUNS} It gets sample data and none of your logins, but iStack can't lock it away from your files here.`;

/** A string as the profile's language writes it. */
const quote = (text: string) => `"${text.replace(/[\\"]/g, "\\$&")}"`;

/** The path with its links followed as far as it exists, as the sandbox sees it. */
function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return dirname(path) === path ? path : join(real(dirname(path)), basename(path));
  }
}

const under = (paths: string[]) =>
  [...new Set(paths.map(real))].map((path) => `(subpath ${quote(path)})`).join(" ");

/** The home folders: the environment's and the user's own. */
const homes = (env: NodeJS.ProcessEnv) => [env.HOME || homedir(), userInfo().homedir];

/** iStack's own files, wherever the environment puts them, with what it keeps beside its tickets. */
function engineFiles(env: NodeJS.ProcessEnv): string[] {
  const store = storePath(env);
  const beside = ["mirrors", "work", "runs", "proofs"].map((name) => join(dirname(store), name));
  const files = ["", "-wal", "-shm", "-journal"].map((end) => `${store}${end}`);
  return [settingsPath(env), ledgerPath(env), ...files, ...beside];
}

/** What it may neither read nor change. */
function kept(env: NodeJS.ProcessEnv): string[] {
  const names = [
    ...[".istack", ...HOME_SECRETS],
    ...["Library/Application Support/iStack", "Library/Application Support/istack"],
  ];
  return [
    ...homes(env).flatMap((home) => names.map((name) => join(home, name))),
    ...engineFiles(env),
  ];
}

export interface LockPlaces {
  /** The environment the user's own iStack runs with. */
  env: NodeJS.ProcessEnv;
  /** The folder that holds the copy. */
  dir: string;
  session: string;
  /** One more folder this step may write in. */
  cache?: string;
}

/** The temp and cache folders a Mac gives each user, which any window needs. */
const MAC_TEMPS = '(regex #"^/private/var/folders/")';

/**
 * The sandbox-exec profile; later rules win over earlier ones. pnpm needs its fixed lock folder. The
 * sockets denied are where the login's ssh agent and the apps in the home folder listen.
 */
export function lockProfile({ env, dir, session, cache }: LockPlaces): string {
  const port = enginePort(env);
  const own = [dir, claudeTemp(session)];
  const locks = `/private/tmp/pnpm-store-operation-locks-${process.getuid?.()}`;
  const writable = [...own, locks, "/dev", ...(cache ? [cache] : [])];
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(allow file-write* ${MAC_TEMPS} ${under(writable)})`,
    `(deny file-read* file-write* ${under(kept(env))})`,
    `(allow file-read* file-write* ${under(own)})`,
    `(deny process-exec* (literal "/usr/bin/security"))`,
    `(deny network-outbound ${under([...homes(env), "/private/tmp"])})`,
    port > 0 ? `(deny network-outbound (remote ip "localhost:${port}"))` : "",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    "(deny process-info*)",
    "(allow process-info* (target same-sandbox))",
  ]
    .filter(Boolean)
    .join("\n");
}

/** `command` behind the lock; as it is where there is none, which `lockWords` has said. */
export const locked = (command: string[], places: LockPlaces): string[] =>
  process.platform === "darwin"
    ? ["/usr/bin/sandbox-exec", "-p", lockProfile(places), ...command]
    : command;
