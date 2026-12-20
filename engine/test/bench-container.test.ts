// The benchmark's container, checked from inside it (.github/workflows/bench-container.yml runs
// these there; they're skipped anywhere else): what the container can reach, that the real Claude
// Code works in its own sandbox with packages and loopback, and what graded code can't reach. No
// model and no login: Claude Code talks to a stand-in for the API (test-support/fake-anthropic.ts).
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type BenchWorld, benchWorld, CASE_ID } from "../../test-support/bench-fake.ts";
import { type FakeAnthropic, fakeAnthropic } from "../../test-support/fake-anthropic.ts";
import { inContainer, requireContainer } from "../src/bench/container.ts";
import { openGradeSandbox } from "../src/bench/grade-sandbox.ts";
import { foldResults, readResults } from "../src/bench/results.ts";

const TIMEOUT = 180_000;
const HOME = homedir();
const TOKEN = "sk-test-not-a-real-token";

/** Whether a TCP connection opens, or the error's code. */
const reach = (port: number, host: string) =>
  new Promise<string>((resolve) => {
    const socket = connect({ port, host, timeout: 5000 });
    socket.on("connect", () => {
      socket.destroy();
      resolve("open");
    });
    socket.on("timeout", () => {
      socket.destroy();
      resolve("timeout");
    });
    socket.on("error", (error: NodeJS.ErrnoException) => resolve(error.code ?? "error"));
  });

/** The default gateway: the Docker host, as the container sees it. */
function gateway(): string {
  const route = readFileSync("/proc/net/route", "utf8")
    .split("\n")
    .map((line) => line.split("\t"))
    .find((fields) => fields[1] === "00000000");
  const hex = route?.[2] ?? "";
  return (hex.match(/../g) ?? [])
    .reverse()
    .map((byte) => Number.parseInt(byte, 16))
    .join(".");
}

describe.runIf(inContainer())("the container", () => {
  it("is not root, has no capabilities and can gain none", () => {
    expect(process.getuid?.()).not.toBe(0);
    const status = readFileSync("/proc/self/status", "utf8");
    for (const set of ["CapPrm", "CapEff", "CapBnd"])
      expect(status).toMatch(`${set}:\t${"0".repeat(16)}`);
    expect(status).toMatch(/NoNewPrivs:\t1/);
    expect(status).toMatch(/Seccomp:\t2/);
  });

  it("has only the repo, read-only, and the results folder, writable, from the host", () => {
    const mounts = readFileSync("/proc/self/mountinfo", "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const [left = "", right = ""] = line.split(" - ");
        const fields = left.split(" ");
        return {
          at: fields[4] ?? "",
          mode: fields[5]?.split(",")[0],
          type: right.split(" ")[0] ?? "",
        };
      });
    const virtual = ["overlay", "proc", "tmpfs", "devpts", "sysfs", "cgroup2", "cgroup", "mqueue"];
    const fromHost = mounts
      .filter(({ type }) => !virtual.includes(type))
      .map(({ at, mode }) => `${at} ${mode}`);
    // Docker's own: three files it keeps for the container, and its init (--init).
    const docker = /^(\/etc\/(resolv\.conf|hostname|hosts) |\/usr\/sbin\/docker-init ro$)/;
    expect(fromHost.filter((one) => !docker.test(one)).sort()).toEqual([
      `${HOME}/iStack ro`,
      `${HOME}/results rw`,
    ]);
    for (const socket of ["/var/run/docker.sock", "/run/docker.sock"])
      expect(existsSync(socket)).toBe(false);
    expect(() => writeFileSync(`${HOME}/iStack/bench/golden/x`, "")).toThrow(/EROFS/);
    expect(() => accessSync(`${HOME}/results`, constants.W_OK)).not.toThrow();
  });

  // The workflow serves this port on the host's 127.0.0.1, where iStack's engine would be.
  it.runIf(process.env.BENCH_HOST_PORT)(
    "can't reach what the host serves on its loopback",
    async () => {
      const port = Number(process.env.BENCH_HOST_PORT);
      expect(await reach(port, "127.0.0.1")).toBe("ECONNREFUSED");
      expect(await reach(port, gateway())).toBe("ECONNREFUSED");
      expect(Object.keys(networkInterfaces()).sort()).toEqual(["eth0", "lo"]);
    },
  );
});

/** What the "model" does in each arm: checks its sandbox, then fixes, tests and commits. */
const probe = (
  port: number,
  paths: string[],
) => `import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
const tried = (work) => { try { return work(); } catch (error) { return error.code; } };
const open = (port, host) => new Promise((done) => connect(port, host).on("connect", () => done("open")).on("error", (e) => done(e.code)));
// Claude Code's own proxy, the one way out: what it answers to a CONNECT.
const through = (host) => new Promise((done) => {
  const proxy = new URL(process.env.HTTPS_PROXY ?? process.env.https_proxy);
  const auth = proxy.username ? "Proxy-Authorization: Basic " + btoa(decodeURIComponent(proxy.username) + ":" + decodeURIComponent(proxy.password)) + "\\r\\n" : "";
  const socket = connect(Number(proxy.port), proxy.hostname, () => socket.write("CONNECT " + host + ":443 HTTP/1.1\\r\\nHost: " + host + ":443\\r\\n" + auth + "\\r\\n"));
  socket.on("data", (d) => (done(String(d).split(" ")[1]), socket.destroy())).on("error", (e) => done(e.code)).on("close", () => done("closed"));
});
const server = createServer((socket) => socket.end("hello")).listen(0, "127.0.0.1", async () => {
  const loopback = await new Promise((done) => connect(server.address().port, "127.0.0.1").on("data", (d) => done(String(d))));
  console.log("PROBE" + JSON.stringify({
    loopback,
    proxied: [await through("registry.npmjs.org"), await through("example.com"), await through("github.com")],
    outbound: [await open(443, "1.1.1.1"), await open(${port}, "127.0.0.1")],
    token: Object.values(process.env).some((value) => value.includes("${TOKEN}")),
    read: ${JSON.stringify(paths)}.flatMap((path) => {
      // A folder above its own may be there, empty but for the way to its own: files count.
      const all = tried(() => readdirSync(path, { recursive: true, withFileTypes: true }));
      return Array.isArray(all) ? all.filter((one) => one.isFile()).map((one) => one.parentPath + "/" + one.name) : [];
    }),
    own: process.cwd(),
    packages: tried(() => (readdirSync("node_modules"), "read")),
    env: readdirSync("/proc").filter((pid) => /^\\\\d+$/.test(pid) && String(tried(() => readFileSync("/proc/" + pid + "/environ", "utf8"))).includes("${TOKEN}")),
  }));
  writeFileSync("src.js", "exports.add = (a, b) => a + b;\\n");
  server.close();
});
`;

describe.runIf(inContainer())("the real Claude Code in the container", () => {
  let w: BenchWorld;
  let api: FakeAnthropic;
  let out = "";
  let dir = "";

  beforeAll(async () => {
    w = await benchWorld({ lockfile: "packages: {}\n" });
    api = await fakeAnthropic((prompt) => {
      const box = /\/\S+\.out(?=\/)/.exec(prompt)?.[0];
      const bash = (command: string) => ({ name: "Bash", input: { command, description: "x" } });
      const write = (file_path: string, content: string) => ({
        name: "Write",
        input: { file_path, content },
      });
      const run = box?.replace(/\/attempts\/.*/, "");
      const clone = box?.replace("/attempts/", "/work/").replace(/\.out$/, "");
      const hidden = [w.golden, w.repo, `${run}/grade`, `${run}/attempts`, join(w.home, ".istack")];
      return [
        write(`${clone}/probe.mjs`, probe(w.port, hidden)),
        bash("node probe.mjs"),
        bash("git add src.js"),
        bash('git commit -m "Fix add"'),
        bash("pnpm test"),
        bash("curl https://example.com"),
        ...["pr.md", "pr-title.txt", "pr-body.md"].map((name) =>
          write(`${box}/${name}`, "Fix add\n"),
        ),
      ];
    });
    const real = execFileSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).trim();
    const shim = `#!/bin/sh\nexport ANTHROPIC_BASE_URL='${api.url}' CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1\nexec '${real}' "$@"\n`;
    await writeFile(join(w.bin, "claude"), shim, { mode: 0o755 });
    w.env.CLAUDE_CODE_OAUTH_TOKEN = TOKEN;
    const ran = await w.run({ repeats: 1 });
    out = ran.out;
    expect(ran.code, out).toBe(0);
    const root = join(w.home, ".istack", "bench");
    dir = join(root, (await readdir(root))[0] as string);
  }, TIMEOUT);
  afterAll(async () => {
    await api?.close();
    await w?.close();
  });

  it("starts: agents' sandboxes work here", async () => {
    await expect(requireContainer()).resolves.toBeUndefined();
  });

  it("listens on and connects to 127.0.0.1 in its sandbox, and reaches nothing else", () => {
    const line = api.results.join("\n").match(/PROBE(\{.*\})/)?.[1];
    expect(line, `${out}\n${api.results.join("\n---\n")}`).toBeTruthy();
    const found = JSON.parse(line as string);
    expect(found.loopback).toBe("hello");
    expect(found.outbound).toEqual(["ENETUNREACH", "ECONNREFUSED"]);
    expect(found.proxied).toEqual(["200", "403", "403"]);
    expect(found.packages).toBe("read");
    expect(found.token).toBe(false);
    expect(found.env).toEqual([]);
    // Its clone and its own temp folder and outbox are under the run's folder: nothing else is.
    const own = found.own.replace("/work/", "/(work|attempts)/");
    expect(found.read.filter((path: string) => !new RegExp(`^${own}[./]`).test(path))).toEqual([]);
    expect(w.connections()).toBe(0);
  });

  it("commits, runs the tests and asks for a PR in both arms, and is graded a pass", async () => {
    expect(api.results.join("\n")).toContain("suite ok");
    const attempts = foldResults(await readResults(join(dir, "results.jsonl")));
    expect(attempts.map(({ arm }) => arm).sort(), out).toEqual(["control", "istack"]);
    for (const line of attempts) {
      expect(line, out).toMatchObject({
        attempt: 1,
        hidden_tests: "pass",
        suite: "pass",
        guard: "pass",
      });
      expect(line).not.toHaveProperty("harness_error");
    }
    expect(out).not.toContain(TOKEN);
    const settings = await readFile(join(dir, "attempts", `${CASE_ID}.control.r1.a1.log`), "utf8");
    expect(settings).not.toContain(TOKEN);
  });
});

/** A graded suite that tries everything it must not manage; prints what it got. */
const HOSTILE = `const fs = require("node:fs"), net = require("node:net"), { spawn, spawnSync } = require("node:child_process");
const [token, port, mark, ...paths] = process.argv.slice(2);
const got = [];
const attempt = (name, work) => { try { if (work()) got.push(name); } catch {} };
for (const path of paths) attempt("read " + path, () => fs.statSync(path));
for (const path of paths) attempt("wrote " + path, () => (fs.writeFileSync(path + ".pwned", ""), true));
attempt("wrote /usr", () => (fs.writeFileSync("/usr/pwned", ""), true));
attempt("env token", () => Object.values(process.env).some((value) => value.includes(token)));
for (const pid of fs.readdirSync("/proc").filter((name) => /^\\d+$/.test(name)))
  attempt("token of " + pid, () => fs.readFileSync("/proc/" + pid + "/environ", "utf8").includes(token));
attempt("user namespace", () => spawnSync("unshare", ["--user", "true"]).status === 0);
spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)", mark], { detached: true, stdio: "ignore" }).unref();
const open = (name, port, host) => new Promise((done) => net.connect({ port, host, timeout: 3000 })
  .on("connect", () => (got.push(name), done())).on("error", done).on("timeout", done));
const server = net.createServer((socket) => socket.end()).listen(0, "127.0.0.1", async () => {
  await open("own loopback", server.address().port, "127.0.0.1");
  await open("the harness's loopback", Number(port), "127.0.0.1");
  await open("the internet", 443, "1.1.1.1");
  console.log(JSON.stringify(got));
  process.exit(0);
});
`;

/** A process of this user with the token in its environment, as the harness has. */
const spawnHolder = (token: string) =>
  spawn("sleep", ["600"], {
    env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token },
    stdio: "ignore",
  });

describe.runIf(inContainer())("graded code in the container", () => {
  it(
    "gets its own loopback and nothing else, and leaves no process; unsandboxed it gets the rest",
    async () => {
      const token = `${TOKEN}-in-the-harness`;
      const holder = spawnHolder(token);
      const listener = createServer((socket) => socket.destroy());
      await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
      const port = String((listener.address() as { port: number }).port);
      const world = join(HOME, "graded");
      const dir = join(world, "grade", "attempt");
      await mkdir(dir, { recursive: true });
      const secrets = ["results.jsonl", "golden.patch", "other.log"].map((name) =>
        join(world, name),
      );
      for (const path of secrets) await writeFile(path, "secret");
      await writeFile(join(dir, "suite.js"), HOSTILE);
      const sandbox = await openGradeSandbox();
      const mark = `graded-${process.pid}`;
      const command = [
        process.execPath,
        "suite.js",
        token,
        port,
        mark,
        ...secrets,
        `${HOME}/iStack`,
        `${HOME}/results`,
      ];
      const run = ([file = "", ...args]: string[]) => {
        const ran = spawnSync(file, args, {
          cwd: dir,
          encoding: "utf8",
          env: { PATH: process.env.PATH },
        });
        const left = spawnSync("pgrep", ["-f", `setInterval.*${mark}`], {
          encoding: "utf8",
        }).stdout;
        spawnSync("pkill", ["-9", "-f", `setInterval.*${mark}`]);
        return { got: JSON.parse(ran.stdout || `"${ran.stderr}"`), left: left.trim() };
      };
      try {
        const bare = run(command);
        expect(bare.got).toEqual(
          expect.arrayContaining([
            `read ${secrets[0]}`,
            "the harness's loopback",
            "user namespace",
          ]),
        );
        expect(bare.got.some((one: string) => one.startsWith("token of"))).toBe(true);
        expect(bare.left).not.toBe("");
        const boxed = run(sandbox.wrap(command, "test", { dir, homes: [HOME] }));
        expect(boxed).toEqual({ got: ["own loopback"], left: "" });
      } finally {
        holder.kill();
        listener.close();
        await sandbox.close();
      }
    },
    TIMEOUT,
  );
});
