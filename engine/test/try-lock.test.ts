// The lock around a tried pull request's code (engine/src/try/lock.ts): what it says, and on a Mac,
// where alone it exists, what it does. Every rule of it is tried twice there, with the rule and
// without: so each does something, and taking any one away turns a test red. Everything it is kept
// from is a dummy planted here; what a test can't try without asking the user or their other programs
// (the microphone, Apple events, the clipboard) is asked of the Mac instead, which says whether the
// lock would allow it.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as createSocket, type Server as Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { profile as gradeProfile } from "../src/bench/grade-sandbox.ts";
import { type LockPlaces, lockProfile, lockWords, OTHERS_ENV } from "../src/try/lock.ts";

const run = promisify(execFile);

describe("what the code is kept from, in words", () => {
  it("says in one line whose code runs, where, what it can't reach and what it still can", () => {
    const words = lockWords("darwin");
    expect(words).toMatch(/code an agent wrote, on this Mac.*can't reach your iStack/);
    expect(words).toMatch(/your logins or your home folder/);
    expect(words).toMatch(/can use the network and read files kept outside your home folder/);
    expect(words).not.toContain("\n");
    expect(lockWords("linux")).toContain("can't lock it away");
  });

  it("names the homes and iStack's files, wherever the environment puts them, and its port", () => {
    const real = ["settings", "conductor.db", "conductor.db-wal", "ledger"];
    const env = {
      ...{ HOME: "/elsewhere/home", ISTACK_SETTINGS: "/real/settings" },
      ...{ ISTACK_DB: "/real/conductor.db", ISTACK_LEDGER: "/real/ledger" },
      ISTACK_ENGINE_PORT: "4555",
    };
    const lines = lockProfile({ env, own: ["/copy"] }).split("\n");
    const denied = lines.find((line) => line.startsWith("(deny file-read* "));
    for (const path of ["/elsewhere/home", "/Users", ...real.map((name) => `/real/${name}`)]) {
      expect(denied).toContain(`(subpath "${path}")`);
    }
    expect(lines).toContain('(deny network-outbound (remote ip "*:4555"))');
    expect(lockProfile({ env, own: ['/a"b\\c'] })).toContain('(subpath "/a\\"b\\\\c")');
  });

  it("shuts the final check's folder, which holds its checks, wherever the tickets are kept", () => {
    const env = { HOME: "/elsewhere/home", ISTACK_DB: "/moved/conductor.db" };
    expect(lockProfile({ env, own: [] })).toContain('(subpath "/moved/checks")');
  });

  it("hands over no other program's environment, nor does grading's sandbox", () => {
    const places = { env: { HOME: "/elsewhere/home" }, own: ["/copy"] };
    const graded = gradeProfile({ dir: "/copy", homes: ["/elsewhere/home"] }, null);
    const own = "(allow process-info* (target same-sandbox))";
    const kernel = '(deny sysctl-read (sysctl-name-prefix "kern.procargs"))';
    expect(OTHERS_ENV.slice(0, 3)).toEqual(["(deny process-info*)", own, kernel]);
    for (const profile of [lockProfile(places), lockProfile({ ...places, local: true }), graded]) {
      const lines = profile.split("\n");
      expect(lines).toEqual(expect.arrayContaining(OTHERS_ENV));
      // The last word on it: a later rule wins over an earlier one.
      const after = lines.slice(lines.lastIndexOf("(deny process-info*)"));
      expect(after.filter((line) => line.startsWith("(allow"))).toEqual([own]);
    }
  });

  it("opens no folder that holds a home, wherever node is", () => {
    const env = { HOME: "/elsewhere/home" };
    const profile = lockProfile({ env, own: ["/copy"], node: "/elsewhere/home/node" });
    const readable = profile.split("\n").filter((line) => line.startsWith("(allow file-read* "));
    expect(readable.join("\n")).not.toMatch(/\(subpath "\/elsewhere(?:\/home)?"\)/);
  });
});

/** Asks the Mac, from inside a lock, whether it allows `operation`; of `value`, for a filter. */
const ASKS = `
ObjC.import("Foundation");
function run([operation, filter, value, ...zeros]) {
  const types = ["int", "string", "int", ...zeros.map(() => "long"), "string"];
  ObjC.bindFunction("sandbox_check", ["int", types]);
  ObjC.bindFunction("getpid", ["int", []]);
  const said = $.sandbox_check($.getpid(), operation, Number(filter), ...zeros.map(Number), value);
  if (said < 0) throw new Error("the Mac knows no " + operation);
  return said === 0 ? "yes" : "no";
}`;
/** Asks the kernel for the environment of the program of an id. */
const OTHERS = readFileSync(
  join(import.meta.dirname, "../../test-support/shown/others-env.pl"),
  "utf8",
);
/** Whether the program of this id can be looked into. */
const LOOKS = `
ObjC.import("Foundation");
function run([pid]) {
  ObjC.bindFunction("proc_pidpath", ["int", ["int", "void *", "int"]]);
  ObjC.bindFunction("getpid", ["int", []]);
  const room = $.NSMutableData.dataWithLength(4096);
  return $.proc_pidpath(Number(pid) || $.getpid(), room.mutableBytes, 4096) > 0 ? "yes" : "no";
}`;

// Only a Mac has sandbox-exec, so elsewhere nothing here proves the lock itself.
describe.runIf(process.platform === "darwin")("the lock, on a Mac", { timeout: 60_000 }, () => {
  let dir = "";
  let home = "";
  let shared = "";
  let places: LockPlaces;
  let profile = "";
  let port = 0;
  let engine: Server;
  const sockets: Socket[] = [];
  let outside: ChildProcess;
  /** Another program with a made-up login in its environment, as the engine and a worker have a real one. */
  let decoy: ChildProcess;
  const login = `made-up-${randomUUID()}`;
  const name = `istack-lock-${randomUUID()}`;
  const pnpmLocks = `/private/tmp/pnpm-store-operation-locks-${process.getuid?.()}`;

  /** A socket at `path` that says "ok" to whoever reaches it. */
  async function listen(path: string) {
    const socket = createSocket((one) => one.end("ok"));
    sockets.push(socket);
    socket.listen(path);
    await once(socket, "listening");
  }

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "try-")));
    // In the user's home folder, as real homes are, not where temporary files go.
    home = await mkdtemp(join(import.meta.dirname, "../../.istack-lock-test-"));
    shared = `/private/tmp/${name}`;
    const folders = [".istack", ".ssh", ".claude", "Library/Application Support/Google/Chrome"];
    for (const folder of folders) await mkdir(join(home, folder), { recursive: true });
    for (const folder of ["clone", "a.tmp", "istack-review-x"]) await mkdir(join(dir, folder));
    for (const folder of [shared, pnpmLocks]) await mkdir(folder, { recursive: true, mode: 0o700 });
    for (const file of planted()) await writeFile(file, "dummy");
    for (const file of ["mark", "practice.mts"]) await writeFile(join(dir, file), "");
    await listen(join(shared, "agent"));
    await listen(join(dir, "clone/own"));
    engine = createServer((_req, res) => res.end("ok")).listen(0, "127.0.0.1");
    await once(engine, "listening");
    port = (engine.address() as AddressInfo).port;
    outside = spawn("/bin/sleep", ["120"], { stdio: "ignore" });
    // Not one of Apple's own, whose environment the kernel keeps to itself.
    decoy = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], {
      ...{ stdio: "ignore", env: { MADE_UP_LOGIN: login } },
    });
    places = {
      env: { HOME: home, PATH: process.env.PATH, ISTACK_ENGINE_PORT: String(port) },
      own: [join(dir, "clone"), join(dir, "a.tmp")],
      read: [join(dir, "practice.mts")],
      mark: join(dir, "mark"),
    };
    profile = lockProfile(places);
  });
  afterAll(async () => {
    outside?.kill();
    decoy?.kill();
    engine?.close();
    for (const socket of sockets) socket.close();
    for (const path of [dir, home, shared, join(pnpmLocks, name), join(pnpmLocks, `${name}-new`)]) {
      await rm(path, { recursive: true, force: true });
    }
  });

  /** Files of the user's, of another run of iStack's and of another program's, all dummies. */
  const planted = () => [
    ...[".istack/settings", ".ssh/id", ".claude.json", ".claude/login", ".zshrc"].map((file) =>
      join(home, file),
    ),
    join(home, "Library/Application Support/Google/Chrome/Cookies"),
    ...[join(dir, "istack-review-x/report"), join(shared, "file"), join(pnpmLocks, name)],
  ];
  const theirs = () => planted().filter((file) => !file.startsWith(pnpmLocks));

  /** What `command` prints behind the lock of `rules`; null when it fails. */
  const behind = (rules: string, ...command: string[]) =>
    run("/usr/bin/sandbox-exec", ["-p", rules, ...command], { cwd: "/", timeout: 20_000 }).then(
      ({ stdout }) => stdout.trim(),
      () => null,
    );
  type Try = (rules: string) => Promise<boolean | null>;
  const reads =
    (file: string): Try =>
    async (rules) =>
      (await behind(rules, "/bin/cat", file)) !== null;
  const writes =
    (file: string): Try =>
    async (rules) => {
      const before = await readFile(file, "utf8").catch(() => null);
      await behind(rules, "/bin/sh", "-c", 'echo planted >> "$0"', file);
      return (await readFile(file, "utf8").catch(() => null)) !== before;
    };
  const says =
    (...command: string[]): Try =>
    async (rules) =>
      ["ok", "yes"].includes((await behind(rules, ...command)) ?? "");
  const lists = (path: string) => says("/bin/sh", "-c", 'ls "$0" >/dev/null && echo ok', path);
  /** Finds the made-up login by asking the kernel, one way or the other. */
  const environmentOf =
    (which: string): Try =>
    async (rules) => {
      const found = await behind(rules, "/usr/bin/perl", "-e", OTHERS, which, String(decoy.pid));
      return found?.includes(login) ?? false;
    };
  const script = (text: string, ...args: string[]) =>
    says("/usr/bin/osascript", "-l", "JavaScript", "-e", text, ...args);
  // The value goes after a "...", which Apple's own chips pass on the stack, after eight arguments.
  const zeros = process.arch === "arm64" ? ["0", "0", "0", "0", "0"] : [];
  const allows = (operation: string, filter = "0", value = "") =>
    script(ASKS, operation, filter, value, ...zeros);
  const service = (one: string) => allows("mach-lookup", "2", one);
  const reaches = (address: string) =>
    says("/usr/bin/curl", "-gs", "-m", "5", "-H", "Host: 127.0.0.1", `http://${address}:${port}/`);
  const connects = (socket: string) =>
    says("/usr/bin/perl", "-MIO::Socket::UNIX", "-e", CONNECT, socket);
  const CONNECT =
    "my $s = IO::Socket::UNIX->new(Type => SOCK_STREAM, Peer => $ARGV[0]) or exit 1; print <$s>;";
  const LISTEN =
    'IO::Socket::IP->new(Listen => 1, LocalHost => "::1", LocalPort => $ARGV[0]) or exit 1; print "ok";';
  const KILL = 'sleep 30 & if kill "$!"; then echo ok; fi';

  /** Each rule by how its line starts, whether it lets the code do this, and what to try. */
  const RULES: [rule: string, may: boolean, tries: () => Try[]][] = [
    [
      "(deny file-write*)",
      false,
      () => [...planted(), join(home, "new"), join(dir, "app.log")].filter(isTheirs).map(writes),
    ],
    [
      "(deny file-read* (subpath",
      false,
      () => [...theirs(), `/System/Volumes/Data${join(home, ".ssh/id")}`].map(reads),
    ],
    [
      "(allow file-read-metadata",
      true,
      () => [says("/bin/sh", "-c", 'test -d "$0" && echo ok', dir)],
    ],
    ["(allow file-read* (subpath", true, () => [reads(join(dir, "practice.mts"))]],
    ["(allow file-read* file-write*", true, () => [writes(join(dir, "clone/mine"))]],
    [
      "(allow file-write* (literal",
      true,
      () => [says("/bin/sh", "-c", "echo x >/dev/null && echo ok")],
    ],
    [`(allow file-read* (subpath "${pnpmLocks}`, true, () => [reads(join(pnpmLocks, name))]],
    ["(allow file-write-create", true, () => [writes(join(pnpmLocks, `${name}-new`))]],
    ["(allow file-write-data (literal", true, () => [writes(join(dir, "mark"))]],
    ["(deny network-outbound (remote unix", false, () => [connects(join(shared, "agent"))]],
    ["(allow network-outbound (literal", true, () => [connects(join(dir, "clone/own"))]],
    [
      "(deny network-outbound (remote ip",
      false,
      () =>
        ["127.0.0.1", "localhost", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]", "0.0.0.0"].map(reaches),
    ],
    [
      "(deny network-bind",
      false,
      () => [says("/usr/bin/perl", "-MIO::Socket::IP", "-e", LISTEN, String(port))],
    ],
    [
      "(deny mach-lookup",
      false,
      () =>
        ["SecurityServer", "securityd.xpc", "pasteboard.1", "sysmond"].map((one) =>
          service(`com.apple.${one}`),
        ),
    ],
    ["(deny user-preference-write", false, () => [allows("user-preference-write")]],
    ["(deny device-microphone", false, () => [allows("device-microphone")]],
    ["(deny device-camera", false, () => [allows("device-camera")]],
    ["(deny hid-control", false, () => [allows("hid-control")]],
    ["(deny lsopen", false, () => [allows("lsopen")]],
    ["(deny appleevent-send", false, () => [allows("appleevent-send")]],
    ["(deny mach-priv-task-port", false, () => [allows("mach-priv-task-port")]],
    [
      "(deny signal",
      false,
      () => [says("/bin/sh", "-c", 'kill -0 "$0" && echo ok', String(outside.pid))],
    ],
    ["(allow signal", true, () => [says("/bin/sh", "-c", KILL)]],
    ["(deny process-info*", false, () => [script(LOOKS, String(outside.pid))]],
    ["(allow process-info*", true, () => [script(LOOKS, "0")]],
    ["(deny sysctl-read", false, () => [environmentOf("49"), environmentOf("38")]],
    [
      "(deny process-exec* file-read* (literal",
      false,
      () => [
        says("/bin/sh", "-c", "/bin/launchctl help 2>&1 | grep -qi usage && echo ok"),
        says("/bin/sh", "-c", 'head -c 4 "$0" >/dev/null && echo ok', "/bin/launchctl"),
      ],
    ],
    [
      '(deny file-read* (subpath "/cores")',
      false,
      () => ["/cores", "/Library/Logs", "/private/var/log"].map(lists),
    ],
  ];
  const isTheirs = (file: string) => !file.startsWith(pnpmLocks);

  it.each(RULES)("holds with %s, and not without it", async (rule, may, tries) => {
    const lines = profile.split("\n");
    const at = lines.findIndex((line) => line.startsWith(rule));
    expect(at, "the rule is in the lock").toBeGreaterThan(0);
    const without = lines.toSpliced(at, 1).join("\n");
    const all = async (rules: string) => {
      const found = [];
      for (const one of tries()) found.push(await one(rules));
      return found;
    };
    const every = (can: boolean) => tries().map(() => can);
    expect(await all(profile), "with it").toEqual(every(may));
    expect(await all(without), "without it").toEqual(every(!may));
  });

  it("finds a made-up login in another program with no lock, and none behind it", async () => {
    const open = "(version 1)\n(allow default)";
    const graded = gradeProfile({ dir: join(dir, "clone"), homes: [home] }, null);
    for (const which of ["49", "38"]) {
      expect(await environmentOf(which)(open)).toBe(true);
      expect(await environmentOf(which)(profile)).toBe(false);
      expect(await environmentOf(which)(graded)).toBe(false);
    }
  });

  it("holds no other program's memory", async () => {
    for (const one of ["mach-task-read", "mach-task-inspect"])
      expect(await allows(one)(profile)).toBe(false);
  });

  it("has no rule that isn't tried here", () => {
    const [version, start, ...rules] = profile.split("\n");
    expect([version, start]).toEqual(["(version 1)", "(allow default)"]);
    expect(rules.filter((line) => !RULES.some(([rule]) => line.startsWith(rule)))).toEqual([]);
    expect(rules).toHaveLength(RULES.length);
  });

  it("looks up this Mac's own name and asks for no other, when it may reach only this Mac", async () => {
    const local = lockProfile({ ...places, local: true });
    const LOOKUP = `require("node:dns").lookup("localhost", (no) => console.log(no ? "no" : "ok"))`;
    const ASK = `IO::Socket::UNIX->new(Type => SOCK_STREAM, Peer => $ARGV[0]) or exit 1; print "ok";`;
    const socket = says(
      ...["/usr/bin/perl", "-MIO::Socket::UNIX", "-e", ASK, "/private/var/run/mDNSResponder"],
    );
    const ways = [socket, service("com.apple.dnssd.service")];
    for (const way of ways) expect(await way(profile)).toBe(true);
    for (const way of ways) expect(await way(local)).toBe(false);
    expect(await says(process.execPath, "-e", LOOKUP)(local)).toBe(true);
    expect(await connects(join(dir, "clone/own"))(local)).toBe(true);
  });

  it("lets the code plant no link in a folder that isn't its own", async () => {
    const link = (path: string) => behind(profile, "/bin/ln", "-s", join(home, ".zshrc"), path);
    for (const path of [join(pnpmLocks, `${name}-new`), join(dir, "app.log")]) {
      await rm(path, { force: true });
      expect(await link(path)).toBeNull();
      expect(existsSync(path)).toBe(false);
    }
    // Nor swap one of iStack's own files for one.
    expect(await behind(profile, "/bin/rm", "-f", join(dir, "mark"))).toBeNull();
    expect(
      await behind(profile, "/bin/mv", join(dir, "practice.mts"), join(dir, "clone/x")),
    ).toBeNull();
  });

  it("starts nothing by way of the Mac's own launcher", async () => {
    expect(await allows("job-creation")(profile)).toBe(false);
  });
});
