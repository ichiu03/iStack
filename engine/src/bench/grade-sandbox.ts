// The sandbox grading runs an attempt's code in (docs/architecture.md, "Benchmark runs"). Grading
// installs and runs code the worker wrote, so it gets what Claude Code's own sandbox would give
// it: on macOS, `sandbox-exec` with a profile that denies by default, hides the home folder (but
// the attempt's own grading folder and the node toolchain), allows writes only in that grading
// folder, allows no other process to act for it (Launch Services, Apple events, the pasteboard),
// and allows network only to a local proxy that lets through registry.npmjs.org, and only while
// installing; tests run with no network at all. On Linux (the benchmark's container), bubblewrap
// with every namespace its own: it sees only the system's folders and its grading folder, its
// processes end with it, and its network is a loopback of its own, so a suite can serve on
// 127.0.0.1 and reach nothing else. Where no sandbox can start, the run refuses to grade.
// Claude Code's sandbox runtime (`srt`) would do the same, but it isn't a dependency of the engine,
// which imports only node built-ins.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Socket, connect as tcp } from "node:net";
import { homedir, tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { OTHERS_ENV } from "../try/lock.ts";

/** Where one attempt's grading may read and write: its folder, which holds its checkout and caches. */
export interface GradePlaces {
  dir: string;
  /** The home folders to hide: the environment's and the user's. */
  homes: string[];
  /** The engine's PATH folders, which graded code may also run programs from (not if hidden). */
  bins?: string[];
}

export type Phase = "install" | "test";

export interface GradeSandbox {
  /** `command` wrapped to run sandboxed, and the variables that phase needs (the proxy's). */
  wrap(command: string[], phase: Phase, places: GradePlaces): string[];
  env(phase: Phase): Record<string, string>;
  close(): Promise<void>;
}

/** The one host installs may reach. */
export const REGISTRY = "registry.npmjs.org";

const quote = (path: string) => `"${path.replace(/["\\]/g, "\\$&")}"`;
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

/** Every folder above `path`, which resolving it (lstat, realpath) needs to see. */
function ancestors(path: string): string[] {
  const above: string[] = [];
  for (let at = dirname(path); at !== dirname(at); at = dirname(at)) above.push(at);
  return above;
}

/** The node toolchain's folder (the prefix of this node), which tests and pnpm need to read. */
const toolchain = () => real(dirname(dirname(real(process.execPath))));

/** Claude Code's temp folders, shared (`claude-<uid>`) and each live worker's (`ist-<session>`). */
const CLAUDE_TEMPS = `(subpath "/private/tmp/claude-${process.getuid?.()}") (regex #"^/private/tmp/ist-")`;

/**
 * pnpm 12 keeps its store's operation locks in a fixed folder (`/tmp/pnpm-store-operation-locks-<uid>`,
 * whatever TMPDIR says): the one place outside the grading folder installs may write.
 */
const PNPM_LOCKS = `(subpath "/private/tmp/pnpm-store-operation-locks-${process.getuid?.()}")`;

/** Where graded code may run programs from: the toolchain, the system's and the package managers'. */
const EXECUTABLES = [
  "/bin",
  "/usr/bin",
  "/usr/sbin",
  "/usr/libexec",
  "/opt/homebrew",
  "/usr/local",
  "/Library/Developer/CommandLineTools",
  "/Applications/Xcode.app/Contents/Developer",
];

/**
 * What lets a program reach past the sandbox through another process, denied by name on top of
 * `deny default`: Launch Services (`open`, which starts apps outside it), Apple events
 * (`osascript`), the pasteboard and the URL session daemon.
 */
const ESCAPES = [
  "(deny lsopen)",
  "(deny appleevent-send)",
  `(deny mach-lookup ${[
    "com.apple.coreservices.launchservicesd",
    "com.apple.lsd.mapdb",
    "com.apple.lsd.modifydb",
    "com.apple.pasteboard.1",
    "com.apple.nsurlsessiond",
    "com.apple.coreservices.appleevents",
  ]
    .map((name) => `(global-name "${name}")`)
    .join(" ")})`,
];

/**
 * The sandbox-exec profile (Apple's SBPL; later rules win over earlier ones). From `deny default`
 * plus Apple's base rules for command-line tools (`bsd.sb`: the system libraries and a few system
 * services): programs run only from the toolchain, the system's folders and the grading folder;
 * reads anywhere but the home folders and Claude Code's temp folders, and of the home folders only
 * the grading folder and the toolchain (and the metadata of the folders above them), never the
 * toolchain's global npmrc; writes only to the grading folder, pnpm's lock folder and the terminal
 * devices; network
 * only to the proxy, when it is given; none of ESCAPES; and no other program's environment (OTHERS_ENV).
 */
export function profile(places: GradePlaces, proxyPort: number | null): string {
  const dir = quote(real(places.dir));
  const tools = quote(toolchain());
  const above = [real(places.dir), toolchain()].flatMap(ancestors);
  const metadata = [...new Set(above)].map((path) => `(literal ${quote(path)})`).join(" ");
  const homes = places.homes.map((home) => `(subpath ${quote(real(home))})`).join(" ");
  const bins = (places.bins ?? [])
    .filter((bin) => bin.startsWith("/"))
    .map((bin) => quote(real(bin)));
  const runnable = [...EXECUTABLES.map(quote), ...bins, tools, dir].map(
    (path) => `(subpath ${path})`,
  );
  const network =
    proxyPort === null ? "" : `(allow network-outbound (remote ip "localhost:${proxyPort}"))`;
  return [
    "(version 1)",
    "(deny default)",
    '(import "bsd.sb")',
    "(allow process-fork)",
    `(allow process-exec* ${runnable.join(" ")})`,
    "(allow signal (target same-sandbox))",
    "(allow process-info* (target same-sandbox))",
    "(allow sysctl-read)",
    "(allow syscall-unix syscall-mig)",
    "(allow ipc-posix-shm-read* ipc-posix-sem)",
    "(allow pseudo-tty)",
    "(allow file-read*)",
    `(deny file-read* ${homes} ${CLAUDE_TEMPS})`,
    `(allow file-read* (subpath ${dir}) (subpath ${tools}))`,
    `(allow file-read-metadata ${metadata})`,
    `(deny file-read* (literal ${quote(`${toolchain()}/etc/npmrc`)}))`,
    `(allow file-write* (subpath ${dir}) (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/(tty|fd/)"))`,
    `(allow file-write* ${PNPM_LOCKS})`,
    `(allow file-ioctl (literal "/dev/dtracehelper") (regex #"^/dev/(tty|fd/)"))`,
    network,
    ...ESCAPES,
    ...OTHERS_ENV, // the engine's own login is in one
  ].join("\n");
}

/** Where the Linux sandbox finds the registry proxy's socket, and the port it serves it on inside. */
const PROXY_SOCKET = "/run/registry.sock";
const PROXY_PORT = 3128;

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

const inside = (path: string, folders: string[]) =>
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

/**
 * bubblewrap's arguments, up to the command. It starts from an empty root, so what isn't listed
 * here isn't there: no home folder (so no repo, golden set, other attempt, run record or Claude
 * config), nothing of /tmp, no process but its own in /proc. Writes only to the grading folder and
 * its own /tmp (its root is read-only once built). No capabilities, and no user namespaces inside,
 * so it can't get any back.
 * `proxy` is the registry proxy's socket, for installs; without it there is no way out at all.
 */
export function bwrapArgs(places: GradePlaces, proxy: string | null): string[] {
  const dir = real(places.dir);
  const homes = places.homes.map(real);
  const tools = [toolchain(), ...(places.bins ?? []).filter((bin) => bin.startsWith("/")).map(real)]
    .filter((path) => existsSync(path) && !inside(path, ["/usr", "/bin", "/sbin", ...homes]))
    .flatMap((path) => ["--ro-bind", path, path]);
  return [
    ...["--unshare-all", "--unshare-user", "--disable-userns", "--cap-drop", "ALL"],
    ...["--die-with-parent", "--new-session"],
    ...systemFolders(),
    ...["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"],
    ...tools,
    ...["--bind", dir, dir],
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

/** The home folders grading hides: the environment's HOME and the user's own. */
export const homesOf = (env: NodeJS.ProcessEnv) => [
  ...new Set([env.HOME ?? homedir(), userInfo().homedir]),
];

/** Runs a harmless command in the sandbox, so one that can't start stops the run, not a grading. */
async function checkStarts(file: string, args: string[]) {
  await promisify(execFile)(file, args, { timeout: 30_000 }).catch((error: Error) => {
    throw new Error(`grading's sandbox (${file}) won't start: ${error.message}`);
  });
}

/** The variables that send npm and pnpm through the proxy on this port of 127.0.0.1. */
function proxyEnv(port: number): Record<string, string> {
  const url = `http://127.0.0.1:${port}`;
  return { HTTPS_PROXY: url, https_proxy: url, npm_config_https_proxy: url, npm_config_proxy: url };
}

/**
 * The platform's sandbox, checked to start, with its proxy: sandbox-exec on macOS, bubblewrap on
 * Linux. Throws where there is none: grading never runs unsandboxed.
 */
export async function openGradeSandbox(): Promise<GradeSandbox> {
  if (process.platform === "darwin") return openSeatbelt();
  if (process.platform === "linux") return openBubblewrap();
  throw new Error(`grading needs a sandbox, and there is none for ${process.platform}`);
}

async function openBubblewrap(): Promise<GradeSandbox> {
  const dir = await mkdtemp(join(tmpdir(), "istack-registry-"));
  const socket = join(dir, "proxy.sock");
  const proxy = await registryProxy(socket);
  const close = async () => {
    await proxy.close();
    await rm(dir, { recursive: true, force: true });
  };
  try {
    await checkStarts("bwrap", [
      ...bwrapArgs({ dir, homes: homesOf(process.env) }, socket),
      "true",
    ]);
  } catch (error) {
    await close();
    throw error;
  }
  const bwrap = [process.execPath, "-e", SETTLE, "bwrap", "--info-fd", "3"];
  return {
    wrap: (command, phase, places) =>
      phase === "install"
        ? [...bwrap, ...bwrapArgs(places, socket), process.execPath, "-e", BRIDGE, "--", ...command]
        : [...bwrap, ...bwrapArgs(places, null), ...command],
    // Tests have no registry to ask, so npx must take pnpm from the cache the install filled.
    env: (phase): Record<string, string> =>
      phase === "install" ? proxyEnv(PROXY_PORT) : { npm_config_offline: "true" },
    close,
  };
}

async function openSeatbelt(): Promise<GradeSandbox> {
  const check = ["-p", "(version 1)(allow default)(deny network*)", "/usr/bin/true"];
  await checkStarts("/usr/bin/sandbox-exec", check);
  const proxy = await registryProxy();
  const { port } = proxy;
  return {
    wrap: (command, phase, places) => [
      "/usr/bin/sandbox-exec",
      "-p",
      profile(places, phase === "install" ? port : null),
      ...command,
    ],
    env: (phase): Record<string, string> => (phase === "install" ? proxyEnv(port) : {}),
    close: proxy.close,
  };
}
