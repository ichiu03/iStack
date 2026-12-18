// The sandbox grading runs an attempt's code in (docs/architecture.md, "Benchmark runs"). Grading
// installs and runs code the worker wrote, so it gets what Claude Code's own sandbox would give
// it: on macOS, `sandbox-exec` with a profile that hides the home folder (but the attempt's own
// grading folder and the node toolchain), allows writes only in that grading folder, and allows
// network only to a local proxy that lets through registry.npmjs.org, and only while installing.
// Tests run with no network at all. Where no sandbox can start, the run refuses to grade.
// Claude Code's sandbox runtime (`srt`) would do the same, but it isn't a dependency of the engine,
// which imports only node built-ins.
import { execFile } from "node:child_process";
import { realpathSync } from "node:fs";
import { createServer, type Socket, connect as tcp } from "node:net";
import { homedir, userInfo } from "node:os";
import { dirname } from "node:path";
import { promisify } from "node:util";

/** Where one attempt's grading may read and write: its folder, which holds its checkout and caches. */
export interface GradePlaces {
  dir: string;
  /** The home folders to hide: the environment's and the user's. */
  homes: string[];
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
 * The sandbox-exec profile (Apple's SBPL; later rules win over earlier ones). Reads anywhere but
 * the home folders and Claude Code's temp folders, and of the home folders only the grading folder
 * and the toolchain (and the metadata of the folders above them); writes only to the grading
 * folder and the terminal devices; network only to the proxy, when it is given.
 */
export function profile(places: GradePlaces, proxyPort: number | null): string {
  const dir = quote(real(places.dir));
  const above = [real(places.dir), toolchain()].flatMap(ancestors);
  const metadata = [...new Set(above)].map((path) => `(literal ${quote(path)})`).join(" ");
  const homes = places.homes.map((home) => `(subpath ${quote(real(home))})`).join(" ");
  const network =
    proxyPort === null ? "" : `(allow network-outbound (remote ip "localhost:${proxyPort}"))`;
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-read* ${homes} ${CLAUDE_TEMPS})`,
    `(allow file-read* (subpath ${dir}) (subpath ${quote(toolchain())}))`,
    `(allow file-read-metadata ${metadata})`,
    "(deny file-write*)",
    `(allow file-write* (subpath ${dir}) (literal "/dev/null") (literal "/dev/zero") (regex #"^/dev/(tty|fd/)"))`,
    "(deny network*)",
    network,
  ].join("\n");
}

/**
 * An HTTP CONNECT proxy on 127.0.0.1 that tunnels to REGISTRY:443 and refuses everything else:
 * the sandbox lets installs reach only it.
 */
export async function registryProxy(): Promise<{ port: number; close(): Promise<void> }> {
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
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

/**
 * The macOS sandbox, checked to start (a profile that denies something must run a command), with
 * its proxy. Throws where there is none: grading never runs unsandboxed.
 */
export async function openGradeSandbox(): Promise<GradeSandbox> {
  if (process.platform !== "darwin") {
    throw new Error(
      `grading needs a sandbox, and there is none for ${process.platform} yet (macOS: sandbox-exec)`,
    );
  }
  const check = ["-p", "(version 1)(allow default)(deny network*)", "/usr/bin/true"];
  await promisify(execFile)("/usr/bin/sandbox-exec", check, { timeout: 30_000 }).catch(
    (error: Error) => {
      throw new Error(`grading's sandbox (sandbox-exec) won't start: ${error.message}`);
    },
  );
  const proxy = await registryProxy();
  const { port } = proxy;
  const url = `http://127.0.0.1:${port}`;
  return {
    wrap: (command, phase, places) => [
      "/usr/bin/sandbox-exec",
      "-p",
      profile(places, phase === "install" ? port : null),
      ...command,
    ],
    env: (phase): Record<string, string> =>
      phase === "install"
        ? { HTTPS_PROXY: url, https_proxy: url, npm_config_https_proxy: url, npm_config_proxy: url }
        : {},
    close: proxy.close,
  };
}
