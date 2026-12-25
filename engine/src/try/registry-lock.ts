// The lock an install runs behind when nobody vouches for what it installs: the packages of a branch an agent
// changed (docs/architecture.md, "New packages"). On a Mac it is the lock of a tried pull request (lock.ts), whose
// one port is a proxy that lets through the package registry and nothing else. On Linux, where that lock doesn't
// exist, it is bubblewrap: only the system's folders, node's and its own are there, and the only way out is the
// same proxy. Where neither can start, nothing is installed. Grading's sandbox (bench/grade-sandbox.ts)
// is made of the same proxy and the same room.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Socket, connect as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { removeTemp } from "../conductor/delete.ts";
import { type LockPlaces, lockProfile, programs } from "./lock.ts";

/** The one host installs may reach. */
export const REGISTRY = "registry.npmjs.org";

/** Where the Linux sandbox finds the registry proxy's socket, and the port it serves it on inside. */
const PROXY_SOCKET = "/run/registry.sock";
export const PROXY_PORT = 3128;

/**
 * Runs the command after it with 127.0.0.1:PROXY_PORT carried to PROXY_SOCKET: an install's only
 * way out of a sandbox whose network is its own loopback. It listens before the command starts.
 */
const BRIDGE = `const net = require("node:net");
const server = net.createServer((client) => {
  const proxy = net.connect("${PROXY_SOCKET}");
  client.on("error", () => proxy.destroy());
  proxy.on("error", () => client.destroy());
  client.pipe(proxy).pipe(client);
});
server.listen(${PROXY_PORT}, "127.0.0.1", () => {
  const [file, ...args] = process.argv.slice(1);
  const child = require("node:child_process").spawn(file, args, { stdio: "inherit" });
  child.on("error", (error) => { console.error(error.message); process.exit(127); });
  child.on("exit", (code) => process.exit(code ?? 1));
});`;

/**
 * Runs bwrap (the command after it) and exits as it did, once nothing of its sandbox is left.
 * bubblewrap's init (pid 1 of the sandbox) reports the command's exit at once, and bwrap returns on
 * that report: what the command left running dies only after, when --die-with-parent kills the
 * init and the kernel kills the rest of its pid namespace. So bwrap names the init on
 * `--info-fd 3`, and this waits until the init is a zombie or gone (the same start time tells a
 * reused pid apart), which the kernel allows only once everything else in the namespace is gone.
 * It runs outside the sandbox, where graded code can neither see nor stop it.
 */
const SETTLE = `const { spawn } = require("node:child_process");
const { readFileSync } = require("node:fs");
const stat = (pid) => { try { return readFileSync("/proc/" + pid + "/stat", "utf8").split(") ").pop().split(" "); } catch { return null; } };
const [file, ...args] = process.argv.slice(1);
const child = spawn(file, args, { stdio: ["inherit", "inherit", "inherit", "pipe"] });
let info = "", init = null;
child.stdio[3].on("data", (chunk) => {
  info += chunk;
  const pid = /"child-pid": *(\\d+)/.exec(info)?.[1];
  if (pid && !init) init = { pid, born: stat(pid)?.[19] };
});
child.on("error", (error) => { console.error(error.message); process.exit(127); });
child.on("close", (code) => {
  const settle = () => {
    const now = init && stat(init.pid);
    if (now && now[19] === init.born && !"ZX".includes(now[0])) return setTimeout(settle, 5);
    process.exit(code ?? 1);
  };
  settle();
});`;

/** Runs what comes after them, bubblewrap's own arguments first (SETTLE), and in it with the way out (BRIDGE). */
export const BWRAP = [process.execPath, "-e", SETTLE, "bwrap", "--info-fd", "3"];
export const BRIDGED = [process.execPath, "-e", BRIDGE, "--"];

/** Whether a path is one of these folders, or in one. */
export const inside = (path: string, folders: string[]) =>
  folders.some((folder) => path === folder || path.startsWith(`${folder}/`));

/** The system's top folders as they are here: a link (Debian's /bin) stays a link. */
function systemFolders(): string[] {
  return ["/usr", "/etc", "/bin", "/sbin", "/lib", "/lib64"].flatMap((path) => {
    if (!existsSync(path)) return [];
    return lstatSync(path).isSymbolicLink()
      ? ["--symlink", readlinkSync(path), path]
      : ["--ro-bind", path, path];
  });
}

/** What is in bubblewrap's room, by real paths. */
export interface BwrapRoom {
  /** The folders it may read and change. */
  own: string[];
  /** More folders it may only read. */
  read?: string[];
  /** The folders it may run programs from, beside the system's. */
  tools: string[];
  /** The registry proxy's socket; null for no way out. */
  proxy: string | null;
}

/**
 * bubblewrap's arguments, up to the command. It starts from an empty root, so what isn't listed
 * here isn't there: nothing of a home or of /tmp, no process but its own in /proc. Writes only to its own
 * folders and its own /tmp (its root is read-only once built). No capabilities, and no user namespaces
 * inside, so it can't get any back.
 */
export function bwrapRoom({ own, read = [], tools, proxy }: BwrapRoom): string[] {
  const bind = (how: "--bind" | "--ro-bind", paths: string[]) =>
    paths.flatMap((path) => [how, path, path]);
  const more = tools.filter((path) => existsSync(path) && !inside(path, ["/usr", "/bin", "/sbin"]));
  return [
    ...["--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL"],
    ...["--die-with-parent", "--new-session"],
    ...systemFolders(),
    ...["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"],
    ...bind("--ro-bind", more),
    ...bind("--bind", own),
    ...bind("--ro-bind", read),
    ...(proxy ? ["--bind", proxy, PROXY_SOCKET] : []),
    ...["--remount-ro", "/"],
    "--",
  ];
}

/**
 * An HTTP CONNECT proxy that tunnels to REGISTRY:443 and refuses everything else: the sandbox lets
 * installs reach only it. On a free port of 127.0.0.1, or on the Unix socket `path` (port 0 then).
 */
export async function registryProxy(
  path?: string,
): Promise<{ port: number; close(): Promise<void> }> {
  const open = new Set<Socket>();
  const server = createServer((client) => {
    open.add(client);
    client.on("close", () => open.delete(client));
    client.once("data", (head) => {
      const target = /^CONNECT ([^\s:]+):(\d+) HTTP/.exec(head.toString("latin1"));
      if (!target || target[1] !== REGISTRY || target[2] !== "443") {
        client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
        return;
      }
      const upstream = tcp(443, REGISTRY, () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on("error", () => client.destroy());
      client.on("error", () => upstream.destroy());
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    if (path) server.listen(path, resolve);
    else server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    port: address && typeof address === "object" ? address.port : 0,
    // Closing waits for open tunnels, so an install's keep-alive ones are cut first.
    close: () =>
      new Promise((resolve) => {
        for (const socket of open) socket.destroy();
        server.close(() => resolve());
      }),
  };
}

/** Runs a harmless command in the sandbox, so that one that can't start is known before anything is to run in it. */
export async function checkStarts(what: string, file: string, args: string[]) {
  await promisify(execFile)(file, args, { timeout: 30_000 }).catch((error: Error) => {
    throw new Error(`${what} (${file}) won't start: ${error.message}`);
  });
}

/** The variables that send npm and pnpm through the proxy on this port of 127.0.0.1. */
export function proxyEnv(port: number): Record<string, string> {
  const url = `http://127.0.0.1:${port}`;
  return { HTTPS_PROXY: url, https_proxy: url, npm_config_https_proxy: url, npm_config_proxy: url };
}

/** `command` as it runs behind the lock, and the variables it needs there. */
export interface RegistryLock {
  wrap(command: string[]): string[];
  env: Record<string, string>;
}

const WHAT = "the sandbox for packages";

async function onMac<T>(places: LockPlaces, work: (lock: RegistryLock) => Promise<T>): Promise<T> {
  const proxy = await registryProxy();
  try {
    const locked = ["/usr/bin/sandbox-exec", "-p", lockProfile({ ...places, only: proxy.port })];
    await checkStarts(WHAT, locked[0] as string, [...locked.slice(1), "/usr/bin/true"]);
    return await work({
      wrap: (command) => [...locked, ...command],
      env: proxyEnv(proxy.port),
    });
  } finally {
    await proxy.close();
  }
}

async function onLinux<T>(
  places: LockPlaces,
  work: (lock: RegistryLock) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "istack-registry-"));
  const socket = join(dir, "proxy.sock");
  const proxy = await registryProxy(socket);
  try {
    const real = (paths: string[]) => paths.map((one) => realpathSync(one));
    const { own, read = [], fixed = [], change = [] } = places;
    const room = bwrapRoom({
      ...{ own: [...real(own), ...change], read: [...real(read), ...fixed] },
      ...{ tools: programs(places), proxy: socket },
    });
    await checkStarts(WHAT, "bwrap", [...room, "true"]);
    return await work({
      wrap: (command) => [...BWRAP, ...room, ...BRIDGED, ...command],
      // The app's own program, where the engine runs in it, is node only when told so.
      env: {
        ...proxyEnv(PROXY_PORT),
        ...(process.versions.electron && { ELECTRON_RUN_AS_NODE: "1" }),
      },
    });
  } finally {
    await proxy.close();
    await removeTemp(dir);
  }
}

/**
 * Has `work` run commands that may change only `places.own`, read none of the user's files,
 * iStack's or another run's, and reach only the package registry. Throws where there is no such lock.
 */
export function behindRegistryLock<T>(
  places: LockPlaces,
  work: (lock: RegistryLock) => Promise<T>,
): Promise<T> {
  if (process.platform === "darwin") return onMac(places, work);
  if (process.platform === "linux") return onLinux(places, work);
  throw new Error(`iStack has no sandbox for packages on ${process.platform}`);
}
