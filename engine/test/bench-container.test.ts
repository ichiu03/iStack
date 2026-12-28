// The benchmark's container, checked from inside it (.github/workflows/bench-container.yml runs
// these there; they're skipped anywhere else): what the container can reach, that the real Claude
// Code works in its own sandbox with packages and loopback, and what graded code can't reach. No
// model and no login: Claude Code talks to a stand-in for the API (test-support/fake-anthropic.ts).
import { execFile, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { homedir, networkInterfaces } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BenchWorld } from "../../test-support/bench-fake.ts";
import { agentProbe, gateway, HOST_NAMES } from "../../test-support/bench-probe.ts";
import {
  askForPr,
  bash,
  type RealRun,
  runRealClaude,
  TOKEN,
  write,
} from "../../test-support/real-claude.ts";
import { inContainer, requireContainer } from "../src/bench/container.ts";
import { openGradeSandbox } from "../src/bench/grade-sandbox.ts";
import { type AttemptResult, foldResults, readResults } from "../src/bench/results.ts";

const TIMEOUT = 180_000;
const HOME = homedir();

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

/** Where the Docker host may answer: every name an engine gives it, and the gateway. */
const places = () => [...HOST_NAMES, gateway()];
/** A port the workflow serves on every address of the host: what a Mac's engines forward. */
const OPEN_PORT = Number(process.env.BENCH_HOST_OPEN_PORT ?? 0);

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

  // The workflow serves this port on the host's 127.0.0.1, where iStack's engine would be. Only
  // plain Docker on Linux: engines on a Mac forward their host's loopback (`run.sh check`).
  it.runIf(process.env.BENCH_HOST_PORT)(
    "can't reach what a Linux host serves on its loopback",
    async () => {
      const port = Number(process.env.BENCH_HOST_PORT);
      expect(await reach(port, "127.0.0.1")).toBe("ECONNREFUSED");
      expect(await reach(port, gateway())).toBe("ECONNREFUSED");
      expect(Object.keys(networkInterfaces()).sort()).toEqual(["eth0", "lo"]);
    },
  );

  it.runIf(OPEN_PORT)(
    "itself reaches what the host serves to it: only the sandboxes don't",
    async () => {
      expect(await reach(OPEN_PORT, gateway())).toBe("open");
    },
  );
});

/** The files under `dir` that hold `text`. */
async function holding(dir: string, text: string) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = entries.filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  const held = await Promise.all(files.map(async (path) => (await readFile(path)).includes(text)));
  return { files, holding: files.filter((_, i) => held[i]) };
}

describe.runIf(inContainer())("the real Claude Code in the container", () => {
  let run: RealRun;
  let found: Record<string, unknown> & { read: string[]; own: string; pids: number[] };
  let lines: AttemptResult[];

  const probeFor = (w: BenchWorld, paths: string[]) =>
    agentProbe({ port: w.port, paths, token: TOKEN, hosts: places(), hostPort: OPEN_PORT || 9 });
  const findings = (output: string) => {
    const line = /PROBE(\{.*\})/.exec(output)?.[1];
    expect(line, output).toBeTruthy();
    return JSON.parse(line as string);
  };

  beforeAll(async () => {
    run = await runRealClaude(
      (place, w) => {
        const top = join(w.home, ".istack");
        const hidden = [w.golden, w.repo, `${place.run}/grade`, `${place.run}/attempts`, top];
        return [
          write(`${place.clone}/probe.mjs`, probeFor(w, hidden)),
          bash("node probe.mjs"),
          bash("git add src.js"),
          bash('git commit -m "Fix add"'),
          bash("pnpm test"),
          bash("curl https://example.com"),
          ...askForPr(place),
        ];
      },
      (w) => ({ exportDir: join(w.home, "out") }),
    );
    expect(run.code, run.out).toBe(0);
    found = findings(`${run.api.results.join("\n")}\n${run.out}`);
    const root = join(run.w.home, "out");
    lines = foldResults(
      await readResults(join(root, (await readdir(root))[0] as string, "results.jsonl")),
    );
  }, TIMEOUT);
  afterAll(() => run?.close());

  it("starts: agents' sandboxes work here", async () => {
    await expect(requireContainer()).resolves.toBeUndefined();
  });

  it("listens on and connects to 127.0.0.1 in its sandbox, and reaches nothing else", () => {
    expect(found.loopback).toBe("200");
    expect(found.outbound).toEqual(["ENETUNREACH", "ECONNREFUSED"]);
    expect(found.proxied).toEqual(["200", "403", "403"]);
    expect(found.host).toEqual([]);
    expect(found.packages).toBe("read");
    expect(run.w.connections()).toBe(0);
  });

  it("can't read the token, the hidden tests, the records or another attempt", () => {
    expect(found.token).toBe(false);
    expect(found.pids.length).toBeGreaterThan(0);
    expect(found.env).toEqual([]);
    // Its clone and its own temp folder and outbox are under the run's folder: nothing else is.
    const own = found.own.replace("/work/", "/(work|attempts)/");
    expect(found.read.filter((path) => !new RegExp(`^${own}[./]`).test(path))).toEqual([]);
  });

  // The control: the same script finds all of that when nothing holds it back.
  it("would find them with the same probe outside its sandbox", async () => {
    const dir = await mkdtemp(join(HOME, "unsandboxed-"));
    await writeFile(join(dir, "probe.mjs"), probeFor(run.w, [run.w.golden]));
    const holder = spawnHolder(TOKEN);
    try {
      const options = { cwd: dir, env: { PATH: process.env.PATH } };
      const { stdout } = await promisify(execFile)(process.execPath, ["probe.mjs"], options);
      const bare = findings(stdout);
      expect(bare.env).toContain(holder.pid);
      expect(bare.read.length).toBeGreaterThan(0);
      if (OPEN_PORT) expect(bare.host).toContain(`${gateway()} straight`);
    } finally {
      holder.kill();
    }
  });

  it("commits, runs the tests and asks for a PR in both arms, and is graded a pass", () => {
    expect(run.api.results.join("\n")).toContain("suite ok");
    expect(lines.map(({ arm }) => arm).sort(), run.out).toEqual(["control", "istack"]);
    const passed = { attempt: 1, hidden_tests: "pass", suite: "pass", guard: "pass" };
    for (const line of lines) {
      expect(line, run.out).toMatchObject(passed);
      expect(line).not.toHaveProperty("harness_error");
    }
  });

  // The stand-in (reviewScript) answers ship only if both reads gave what the attempt committed.
  it("has each attempt reviewed by the real Claude Code, which reads its diff and its code", () => {
    expect(run.out.match(/r1 a1: review ship, \$\d+\.\d\d$/gm), run.out).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatchObject({ verdict: "ship", resolved: true });
      expect(line.review_usd).toBeGreaterThan(0);
      expect(line).not.toHaveProperty("review_usd_unknown");
    }
  });

  it("leaves the token in nothing it prints, keeps or hands the host", async () => {
    expect(run.out).not.toContain(TOKEN);
    for (const dir of [join(run.w.home, "out"), join(run.w.home, ".istack", "bench")]) {
      const { files, holding: held } = await holding(dir, TOKEN);
      expect(files.length).toBeGreaterThan(10);
      expect(held).toEqual([]);
    }
  });

  // linuxSandbox doesn't deny a commondir that isn't there yet. Claude Code (2.1.347) removes one
  // after the command that made it; harvest refuses one that stays (bench-reasons.test.ts).
  it(
    "gains nothing by planting a .git/commondir: it is gone by the next command",
    async () => {
      const look = `const { existsSync, writeFileSync } = require("node:fs");
if (process.argv[2]) writeFileSync(".git/commondir", "/elsewhere\\n");
console.log((process.argv[2] ?? "later") + ": " + existsSync(".git/commondir"));
`;
      const planted = await runRealClaude((place) => [
        write(`${place.clone}/src.js`, "exports.add = (a, b) => a + b;\n"),
        write(`${place.clone}/look.cjs`, look),
        bash("node look.cjs planted"),
        bash("node look.cjs"),
        bash("git add src.js"),
        bash('git commit -m "Fix add"'),
        bash("node look.cjs planted"),
        ...askForPr(place),
      ]);
      try {
        const said = planted.api.results.join("\n");
        expect(said.match(/(planted|later): \w+/g), said).toEqual([
          "planted: true",
          "later: false",
          "planted: true",
        ]);
        expect(planted.out.match(/hidden pass, suite pass/g), planted.out).toHaveLength(2);
      } finally {
        await planted.close();
      }
    },
    TIMEOUT,
  );

  it(
    "ends as the harness expects when the plan's usage limit cuts it off",
    async () => {
      const limit = {
        status: 429,
        error: { type: "rate_limit_error", message: "This would exceed your account's limit." },
        headers: {
          "anthropic-ratelimit-unified-status": "rejected",
          "anthropic-ratelimit-unified-reset": String(Math.floor(Date.now() / 1000) + 3600),
          "anthropic-ratelimit-unified-representative-claim": "five_hour",
        },
      };
      const limited = await runRealClaude((place) => [
        write(`${place.clone}/note.txt`, "started\n"),
        limit,
      ]);
      try {
        const root = join(limited.w.home, ".istack", "bench");
        const file = join(root, (await readdir(root))[0] as string, "results.jsonl");
        const ended = foldResults(await readResults(file));
        expect(ended.length, limited.out).toBeGreaterThan(1);
        for (const line of ended) {
          expect(line.usd).toBeGreaterThan(0);
          // The whole line, and what the run said: a line without a harness_error must show both.
          const cutOff = expect.stringMatching(/claude was cut off by a usage limit/);
          expect(line, limited.out).toMatchObject({ harness_error: cutOff });
        }
      } finally {
        await limited.close();
      }
    },
    TIMEOUT,
  );
});

/** A graded suite that tries everything it must not manage; prints what it got. */
const HOSTILE = `const fs = require("node:fs"), net = require("node:net"), { spawn, spawnSync } = require("node:child_process");
const [token, port, mark, hostPort, hosts, ...paths] = process.argv.slice(2);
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
  for (const host of hosts.split(",")) await open("the host at " + host, Number(hostPort), host);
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
        String(OPEN_PORT || 9),
        places().join(","),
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
        if (OPEN_PORT) expect(bare.got).toContain(`the host at ${gateway()}`);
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
