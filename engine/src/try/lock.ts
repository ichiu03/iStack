// What keeps a pull request's code, once the user runs it, from what is theirs: on a Mac every step
// that runs it goes through `sandbox-exec`. It may write only in its own folders (`own`), and read
// nothing of the home folders, the shared temp folders or iStack's files but those and the node that
// runs it. It can't reach the engine that is running, a socket another program listens on, the
// keychain, the clipboard, the microphone or the camera, look into another program or its environment, or
// have one act for it. It is no wall around the rest: the code can still use the network, and read
// programs and files kept outside the home folder, and `lockWords` says so. Only a Mac has this lock.
import { accessSync, constants, realpathSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { enginePort, settingsPath } from "../api.ts";
import { storePath } from "../conductor/store.ts";
import { ledgerPath } from "../ledger/ledger.ts";

const RUNS = "This builds and runs code an agent wrote, on this Mac, as you.";
const RUNS_WEB =
  "This runs code an agent wrote, on this Mac, as you, and opens it in your own browser.";

/** The same for a web app, which reaches less (`only`), and whose page is in the user's browser. */
const webWords = (platform: NodeJS.Platform): string =>
  platform === "darwin"
    ? `${RUNS_WEB} It can't reach your iStack, your logins, your home folder, other programs on this Mac or the network, but it can read files kept outside your home folder, and its page can use the network as any page can.`
    : `${RUNS_WEB} It gets none of your logins, but iStack can't lock it away from your files here.`;

/** The one line the user reads before they run it: what they choose, and what it can't reach. */
export const lockWords = (platform: NodeJS.Platform = process.platform, web = false): string =>
  web
    ? webWords(platform)
    : platform === "darwin"
      ? `${RUNS} It gets sample data and can't reach your iStack, your logins or your home folder, but it can use the network and read files kept outside your home folder.`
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

const each = (filter: "subpath" | "literal", paths: string[]) =>
  [...new Set(paths.map(real))].map((path) => `(${filter} ${quote(path)})`).join(" ");
const under = (paths: string[]) => each("subpath", paths);
/** The same without looking where any of them leads now. */
const asGiven = (paths: string[]) => paths.map((path) => ` (subpath ${quote(path)})`).join("");

/** The home folders: the environment's and the user's own. */
const homes = (env: NodeJS.ProcessEnv) => [env.HOME || homedir(), userInfo().homedir];

/** iStack's own files, wherever the environment puts them, with what it keeps beside its tickets. */
function engineFiles(env: NodeJS.ProcessEnv): string[] {
  const store = storePath(env);
  const beside = [
    ...["mirrors", "work", "runs", "checks", "proofs", "cloud", "conversations", "evidence"],
  ].map((name) => join(dirname(store), name));
  const files = ["", "-wal", "-shm", "-journal"].map((end) => `${store}${end}`);
  return [settingsPath(env), ledgerPath(env), ...files, ...beside];
}

/** Where people and their programs keep files: homes, other disks, and temp folders. */
const SHARED = ["/Users", "/Volumes", "/private/var/folders", "/private/tmp", "/private/var/tmp"];

const above = (path: string): string[] =>
  dirname(path) === path ? [] : [dirname(path), ...above(dirname(path))];

/** Whether a path is one of these folders or in one, as it is written or by where its links lead. */
const isIn = (path: string, folders: string[]) =>
  [path, real(path)].some((one) =>
    folders.some((folder) => [folder, real(folder)].some((own) => `${one}/`.startsWith(`${own}/`))),
  );

/**
 * The first program of this name on PATH, or null. None in the code's `own` folders: the code could put a link
 * there by the name of one, and the folder that leads to would be opened to it.
 */
function onPath(name: string, { env, own }: LockPlaces): string | null {
  const found = (env.PATH ?? "").split(delimiter).find((folder) => {
    if (isIn(folder, own)) return false;
    try {
      accessSync(join(folder, name), constants.X_OK);
      return folder !== "";
    } catch {
      return false;
    }
  });
  return found === undefined ? null : join(found, name);
}

/**
 * Where node and npm are, for those that are in a home folder: the folders of the programs and npm's
 * own files, never a folder that holds a home.
 */
export function programs(places: LockPlaces): string[] {
  const { env, node = process.execPath } = places;
  const found = [node, onPath("node", places), onPath("npm", places)].filter((one) => !!one);
  const bins = (found as string[]).flatMap((one) => [dirname(one), dirname(real(one))]);
  const folders = bins.flatMap((bin) => [bin, join(dirname(bin), "lib/node_modules")]);
  const theirs = homes(env).flatMap((home) => [real(home), ...above(real(home))]);
  return folders.filter((folder) => !theirs.includes(real(folder)));
}

export interface LockPlaces {
  /** The environment the user's own iStack runs with. */
  env: NodeJS.ProcessEnv;
  /** The node that runs it, when that isn't this one. */
  node?: string;
  /** The folders it may read and change. Whatever is in them, or at their paths, is the code's. */
  own: string[];
  /** More files it may only read. */
  read?: string[];
  /**
   * Folders it may only read too, by their real paths, worked out before anything untrusted could change
   * them: one that is a link by now opens nothing of where it leads.
   */
  fixed?: string[];
  /** The same for folders it may change too, which something else that isn't trusted may change meanwhile. */
  change?: string[];
  /**
   * An empty file of iStack's outside `own`, by which what runs behind this lock is told from every
   * other program (left.ts): this lock lets it write in that file and not in the folder it is in.
   */
  mark?: string;
  /** It reaches only this Mac's own ports: not the network, nor what looks up addresses there. */
  local?: boolean;
  /**
   * Of this Mac's own ports it reaches and opens only this one, so no other program's server, such as
   * another run's app: `local`, and less. An install's is a proxy to the package registry (registry-lock.ts).
   */
  only?: number;
}

/**
 * What hands over other programs' environments, and with them any login they were given: the kernel's list
 * of each one's words and environment (KERN_PROCARGS and KERN_PROCARGS2), launchd's account of the programs
 * it started, and what is left of one that crashed. The kernel answers when either `process-info*` or
 * `sysctl-read` allows it, so those two belong together: neither closes it alone.
 */
export const OTHERS_ENV = [
  "(deny process-info*)",
  "(allow process-info* (target same-sandbox))",
  '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))',
  '(deny process-exec* file-read* (literal "/bin/launchctl"))',
  '(deny file-read* (subpath "/cores") (subpath "/Library/Logs") (subpath "/private/var/log"))',
];

/** Services of the Mac's that would hand over the keychain, the clipboard or what other programs run. */
const SERVICES = [
  "com.apple.SecurityServer",
  "com.apple.securityd.xpc",
  "com.apple.pasteboard.1",
  "com.apple.sysmond",
].map((name) => `(global-name ${quote(name)})`);

/**
 * The one folder pnpm shares between all its runs, where each locks its store in an empty file. Plain
 * files only: a link there could lead the user's own pnpm to write somewhere else.
 */
const pnpmLocks = () => {
  const folder = `(subpath "/private/tmp/pnpm-store-operation-locks-${process.getuid?.()}")`;
  const kinds = "(require-any (vnode-type REGULAR-FILE) (vnode-type DIRECTORY))";
  return [
    `(allow file-read* ${folder})`,
    `(allow file-write-create file-write-data file-write-mode (require-all ${folder} ${kinds}))`,
  ];
};

/** How a Mac looks up addresses: a socket and a service. What is asked goes out to the network. */
const LOOKUP = '(literal "/private/var/run/mDNSResponder")';
const LOCAL_ONLY = [
  '(deny mach-lookup (global-name "com.apple.dnssd.service"))',
  '(deny network-outbound (remote ip "*:*"))',
  '(allow network-outbound (remote ip "localhost:*"))',
];
/**
 * The same for one port, on every address of this Mac's, with the sockets in its own folders. The port is in the
 * denial: one allowed after a denial of all, as above, stays shut for about one port in six
 * (lock-port.test.ts).
 */
const onlyPort = (port: number, own: string[]) => [
  '(deny mach-lookup (global-name "com.apple.dnssd.service"))',
  `(deny network-outbound (require-not (remote ip "localhost:${port}")))`,
  `(allow network-outbound ${under(own)})`,
  `(deny network-bind (require-not (local ip "localhost:${port}")))`,
  `(allow network-bind ${under(own)})`,
];

/**
 * The sandbox-exec profile; later rules win over earlier ones. The one socket allowed outside its own
 * folders is how a Mac looks up addresses, and `local` shuts it: a name can carry data out.
 */
export function lockProfile(places: LockPlaces): string {
  const { env, own, read = [], fixed = [], change = [], mark, local, only } = places;
  const port = enginePort(env);
  const kept = [...SHARED, ...homes(env), ...engineFiles(env)];
  const readable = [...programs(places), ...read];
  const parents = [
    ...new Set([...[...own, ...readable].map(real), ...fixed, ...change].flatMap(above)),
  ];
  return [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    `(deny file-read* ${under(kept)})`,
    `(allow file-read-metadata ${each("literal", [...parents, ...homes(env)])})`,
    `(allow file-read* ${under(readable)}${asGiven(fixed)})`,
    `(allow file-read* file-write* ${under(own)}${asGiven(change)})`,
    `(allow file-write* ${each("literal", ["/dev/null", "/dev/zero", "/dev/dtracehelper"])})`,
    ...pnpmLocks(),
    mark ? `(allow file-write-data (literal ${quote(real(mark))}))` : "",
    "(deny network-outbound (remote unix-socket))",
    `(allow network-outbound ${local ? "" : `${LOOKUP} `}${under(own)})`,
    ...(only ? onlyPort(only, own) : local ? LOCAL_ONLY : []),
    // Any address: this Mac answers to more than "localhost", as ::ffff:127.0.0.1.
    port > 0 ? `(deny network-outbound (remote ip "*:${port}"))` : "",
    port > 0 ? `(deny network-bind (local ip "*:${port}"))` : "",
    `(deny mach-lookup ${SERVICES.join(" ")})`,
    "(deny user-preference-write)",
    "(deny device-microphone)",
    "(deny device-camera)",
    "(deny hid-control)",
    "(deny lsopen)",
    "(deny appleevent-send)",
    "(deny mach-priv-task-port mach-task-read mach-task-inspect)", // another program's memory
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    ...OTHERS_ENV,
  ]
    .filter(Boolean)
    .join("\n");
}

/** `command` behind the lock; as it is where there is none, which `lockWords` has said. */
export const locked = (command: string[], places: LockPlaces): string[] =>
  process.platform === "darwin"
    ? ["/usr/bin/sandbox-exec", "-p", lockProfile(places), ...command]
    : command;
