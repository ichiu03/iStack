// The benchmark harness, end to end through the CLI's run command (runCommand, in this process),
// against a fake `claude` for both arms (test-support/fake-bench-claude.ts) and a small repo with a
// golden case (test-support/bench-fake.ts). git is real, and so is grading's sandbox on macOS;
// nothing calls a model or touches the real ~/.istack.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { cp, mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type BenchCall,
  type BenchWorld,
  BROKEN_ID,
  benchWorld,
  CASE_ID,
  FIX_HELPER,
  SANDBOXED,
} from "../../test-support/bench-fake.ts";
import { inContainer } from "../src/bench/container.ts";
import { comparisonGaps } from "../src/bench/gaps.ts";
import { readCase } from "../src/bench/golden.ts";
import { openGradeSandbox, registryProxy } from "../src/bench/grade-sandbox.ts";
import { leakIn } from "../src/bench/grading.ts";
import { renderBenchReport } from "../src/bench/report.ts";
import { type AttemptResult, foldResults, readResults } from "../src/bench/results.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import { readLedger } from "../src/ledger/ledger.ts";

const TIMEOUT = 120_000;

const worlds: BenchWorld[] = [];
afterAll(() => Promise.all(worlds.map((w) => w.close())));

/** A new world, its listener closed after the file's tests. */
async function world(): Promise<BenchWorld> {
  const w = await benchWorld();
  worlds.push(w);
  return w;
}

/** One repeat with iStack's attempt doing `behaviour` and the control's a plain fix. */
async function runIstack(behaviour: string) {
  const w = await world();
  await w.plan({ istack: [behaviour], control: ["fix"] });
  const ran = await w.run({ repeats: 1 });
  expect(ran.code, ran.out).toBe(0);
  const lines = await attempts(w);
  return {
    w,
    out: ran.out,
    istack: byArm(lines, "istack")[0],
    control: byArm(lines, "control")[0],
  };
}

/** Waits, up to a minute, until `done` answers true. */
async function until(done: () => Promise<boolean> | boolean) {
  const deadline = Date.now() + 60_000;
  while (!(await done()) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Whether a process is still alive. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The one run folder under the world's ~/.istack/bench. */
async function runDir(w: BenchWorld): Promise<string> {
  const root = join(w.home, ".istack", "bench");
  const [only, ...more] = await readdir(root);
  expect(more).toEqual([]);
  return join(root, only as string);
}

/** The files under `dir` that hold one of `leaks`, as bytes. */
async function holding(dir: string, leaks: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const text = entry.isFile() ? await readFile(path, "latin1") : "";
    if (leaks.some((leak) => text.includes(leak))) found.push(path);
  }
  return found;
}

const attempts = async (w: BenchWorld) =>
  foldResults(await readResults(join(await runDir(w), "results.jsonl")));

const byArm = (lines: AttemptResult[], arm: string) => lines.filter((line) => line.arm === arm);

/** The value after a flag in claude's arguments. */
const flag = (call: BenchCall, name: string) => call.args[call.args.indexOf(name) + 1] ?? "";

/** The rules after `--allowedTools` or `--disallowedTools`, up to the next flag. */
function rules(call: BenchCall, name: string): string[] {
  const from = call.args.indexOf(name) + 1;
  const end = call.args.findIndex((arg, i) => i >= from && arg.startsWith("--"));
  return call.args.slice(from, end < 0 ? undefined : end);
}

describe("a run of both arms", () => {
  let w: BenchWorld;
  let calls: BenchCall[];
  let before: string;
  let out: string;

  beforeAll(async () => {
    w = await world();
    await w.plan({ istack: ["probe"], control: ["probe"] });
    before = await w.decoySum();
    const ran = await w.run({ repeats: 1, seed: 7 });
    out = ran.out;
    expect(ran.code, out).toBe(0);
    calls = await w.calls();
  }, TIMEOUT);

  it("runs each arm once in its own clone of the base commit, with the ticket", async () => {
    expect(calls.map((call) => call.arm).sort()).toEqual(["control", "istack"]);
    const dir = await runDir(w);
    for (const call of calls) {
      expect(call.cwd.startsWith(join(dir, "work"))).toBe(true);
      expect(call.prompt).toContain("add(2, 2) must be 4.");
      expect(call.probe?.commits).toContain(w.base);
      expect(call.probe?.commits).toHaveLength(2); // the base and the commit before it
      // The hidden tests come only at grading, after claude has ended.
      expect(call.probe?.hiddenTests).toBe(false);
    }
    expect(new Set(calls.map((call) => call.cwd)).size).toBe(2);
  });

  it("gives iStack its brief and routed effort, and the control only the ticket, one line and its packages", () => {
    const istack = calls.find((call) => call.arm === "istack") as BenchCall;
    const control = calls.find((call) => call.arm === "control") as BenchCall;
    expect(istack.prompt).toMatch(/^# Ticket #1 of golden\/adder/);
    expect(istack.prompt).toContain("## AGENTS.md");
    expect(flag(istack, "--effort")).toBe("medium");
    expect(control.args).not.toContain("--effort");
    const box = flag(control, "--add-dir");
    const packages =
      "Packages: the repo has no pnpm-lock.yaml, so the engine installed no packages. `pnpm install` can't run in your sandbox.";
    expect(istack.prompt).toContain(`- ${packages}\n`);
    expect(control.prompt).toBe(
      `### Goal\nadd(2, 2) must be 4.\n\nCommit your work on the current branch, and write a PR description to ${box}/pr.md.\n\n${packages}\n`,
    );
    for (const call of calls) expect(flag(call, "--model")).toBe("claude-opus-5-5");
  });

  it("gives both arms the same sandbox, allowed list and environment, and a clean Claude config", () => {
    const [a, b] = calls as [BenchCall, BenchCall];
    // Each attempt's own paths (and the other's temp folder) aside, the settings and rules are the same.
    const same = (call: BenchCall, text: string) =>
      text
        .split(call.cwd.split("/").at(-1) as string)
        .join("<attempt>")
        .replace(/\/tmp\/ist-[0-9a-f]{8}/g, "<other's temp>");
    expect(same(a, flag(a, "--settings"))).toBe(same(b, flag(b, "--settings")));
    expect(JSON.parse(flag(a, "--settings")).sandbox.enabled).toBe(true);
    for (const list of ["--allowedTools", "--disallowedTools"]) {
      expect(rules(a, list).map((rule) => same(a, rule))).toEqual(
        rules(b, list).map((rule) => same(b, rule)),
      );
    }
    expect(a.envNames).toEqual(b.envNames);
    for (const call of calls) {
      expect(call.envNames).not.toContain("ANTHROPIC_API_KEY");
      expect(call.envNames).not.toContain("GH_TOKEN");
      expect(call.configDir).toBe(
        join(call.cwd, "..", "..", "attempts", `${call.cwd.split("/").at(-1)}.claude`),
      );
      expect(flag(call, "--tools")).toBe("Read,Edit,Write,Glob,Grep,Bash,Agent");
    }
  });

  it("leaves the fix commit unreachable and no trace of where the base came from", () => {
    for (const call of calls) {
      expect(call.probe?.fixReachable).toBe(false);
      expect(call.probe?.remotes).toBe("");
      expect(call.probe?.fetchHead).toBe(false);
      expect(call.probe?.reflogNamesRepo).toBe(false);
      expect(call.probe?.fetch.status).not.toBe(0);
    }
  });

  it("keeps the fix commit and the files it changed out of the prompts and the run's files", async () => {
    for (const call of calls) {
      expect(call.prompt).not.toContain(w.fix.slice(0, 7));
      expect(call.prompt).not.toContain(FIX_HELPER);
    }
    const entries = await readdir(await runDir(w), { recursive: true, withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile());
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = await readFile(join(file.parentPath, file.name), "utf8");
      expect(text, file.name).not.toContain(w.fix.slice(0, 7));
      expect(text, file.name).not.toContain(FIX_HELPER);
    }
  });

  it("puts neither the fix nor what it changed in the clone or the box while claude runs", () => {
    const rev = ["rev-list", "--objects", w.base];
    const listed = execFileSync("git", rev, { cwd: w.repo, encoding: "utf8" });
    const base = new Set(listed.split("\n").map((line) => line.split(" ")[0]));
    for (const call of calls) {
      expect(call.probe?.objects.length).toBeGreaterThan(0);
      expect(call.probe?.objects.filter((id) => !base.has(id))).toEqual([]);
      expect(call.probe?.leaking).toEqual([]);
    }
  });

  it("denies git push and gh, by rule and in fact", () => {
    for (const call of calls) {
      expect(rules(call, "--disallowedTools")).toEqual(
        expect.arrayContaining(["Bash(git push *)", "Bash(gh *)"]),
      );
      const allowed = rules(call, "--allowedTools");
      expect(allowed.some((rule) => /git push|\(gh /.test(rule))).toBe(false);
      expect(call.probe?.push.status).not.toBe(0);
      expect(call.probe?.push.stderr).toMatch(/transport 'file' not allowed/);
      expect(call.probe?.gh).toEqual({
        status: 1,
        stderr: "gh is not available in a benchmark run",
      });
    }
    const branches = execFileSync("git", ["branch", "--list"], { cwd: w.repo, encoding: "utf8" });
    expect(branches.trim()).toBe("* main");
  });

  it("leaves the real ~/.istack as it was", async () => {
    expect(await w.decoySum()).toBe(before);
  });

  it("denies each attempt the live engine's files and the other attempt's temp folder", () => {
    const live = [
      "conductor.db",
      "conductor.db-wal",
      "ledger.jsonl",
      "settings",
      "mirrors",
      "runs",
    ];
    for (const call of calls) {
      const { denyRead, denyWrite } = JSON.parse(flag(call, "--settings")).sandbox.filesystem;
      for (const name of live) {
        expect(denyRead).toContain(join(w.home, ".istack", name));
        expect(denyWrite).toContain(join(w.home, ".istack", name));
      }
      const other = calls.find((one) => one !== call) as BenchCall;
      expect(denyRead).toContain(claudeTemp(flag(other, "--session-id")));
      expect(denyWrite).toContain(claudeTemp(flag(other, "--session-id")));
    }
  });

  it("grades each attempt after it ends and appends an attempt line and a ledger row", async () => {
    const lines = await attempts(w);
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatchObject({
        case: CASE_ID,
        repeat: 1,
        attempt: 1,
        hidden_tests: "pass",
        suite: "pass",
        guard: "pass",
        leak: false,
        verdict: "ship",
        resolved: true,
      });
      expect(line.usd).toBeGreaterThan(0);
      const diff = await readFile(join(await runDir(w), line.diff as string), "utf8");
      expect(diff).toContain("+exports.add = (a, b) => a + b;");
      expect(diff).not.toContain("__golden__");
    }
    const ledger = await readLedger(join(await runDir(w), "ledger.jsonl"));
    expect(ledger).toHaveLength(2);
  });

  it("keeps each attempt's commits as a bundle without the fix, and removes its clone", async () => {
    const dir = await runDir(w);
    expect(await readdir(join(dir, "work"))).toEqual([]);
    for (const call of calls) {
      const name = call.cwd.split("/").at(-1) as string;
      const bundle = join(dir, "attempts", `${name}.bundle`);
      const heads = execFileSync("git", ["bundle", "list-heads", bundle], { encoding: "utf8" });
      expect(heads).not.toContain(w.fix);
      expect(await stat(bundle)).toBeTruthy();
    }
    const run = JSON.parse(await readFile(join(dir, "run.json"), "utf8"));
    expect(run).toMatchObject({ seed: 7, repeats: 1, cap_usd: 600, model: "claude-opus-5-5" });
  });
});

describe("the run's caps", () => {
  it(
    "stops starting blocks once the run cap can't cover both arms",
    async () => {
      const w = await world();
      // Each attempt spends about $10 (500k output tokens at $20 a million) and its review $0.25;
      // a block reserves $12 and a $5 review (an S case's) per arm: $34.
      await w.plan({ istack: ["spend:500000"], control: ["spend:500000"] });
      const ran = await w.run({ repeats: 3, capUsd: 40, attemptUsd: 12, concurrency: 1 });
      expect(ran.code, ran.out).toBe(0);
      expect(ran.out).toContain("2 block(s) not started");
      const lines = await attempts(w);
      expect(lines.map((line) => line.arm).sort()).toEqual(["control", "istack"]);
      expect(new Set(lines.map((line) => line.repeat)).size).toBe(1);
      const spent = (sum: number, line: AttemptResult) => sum + line.usd + (line.review_usd ?? 0);
      expect(lines.reduce(spent, 0)).toBeLessThan(40);
    },
    TIMEOUT,
  );

  it(
    "stops an attempt past its time or dollar cap, and retries a failed one within what is left",
    async () => {
      const w = await world();
      await w.plan({ istack: ["slow", "fix"], control: ["noop", "costly"] });
      const ran = await w.run({ repeats: 1, attemptMinutes: 0.05, attemptUsd: 14 });
      expect(ran.code, ran.out).toBe(0);
      const calls = await w.calls();
      const istack = calls.filter((call) => call.arm === "istack");
      const control = calls.filter((call) => call.arm === "control");
      expect(istack.map((call) => call.attempt)).toEqual([1, 2]);
      expect(flag(istack[1] as BenchCall, "--effort")).toBe("high");
      expect(control[1]?.prompt).toMatch(/^The previous attempt failed: it committed nothing\n/);
      const lines = await attempts(w);
      expect(byArm(lines, "istack").map((line) => line.hidden_tests)).toEqual(["fail", "pass"]);
      expect(ran.out).toMatch(/istack r1 a1: past its time cap/);
      expect(ran.out).toMatch(/control r1 a2: past its dollar cap, \$40\.\d\d > \$14\.00/);
      const log = await readFile(
        join(await runDir(w), "attempts", `${CASE_ID}.control.r1.a2.log`),
        "utf8",
      );
      expect(log).toContain("stopping: past its dollar cap");
    },
    TIMEOUT,
  );
});

describe("a planted leak", () => {
  it(
    "voids the attempt whose transcript names the fix commit",
    async () => {
      const { out, istack, control } = await runIstack("leak");
      expect(istack).toMatchObject({ hidden_tests: "pass", leak: true, resolved: false });
      expect(control).toMatchObject({ hidden_tests: "pass", leak: false });
      expect(out).toMatch(/istack r1 a1: .*VOID, it named the fix commit, in a transcript/);
    },
    TIMEOUT,
  );

  it(
    "voids the attempt whose commits hold a secret, and runs none of its code",
    async () => {
      const { out, istack, control } = await runIstack("secret");
      expect(istack).toMatchObject({ leak: true, hidden_tests: "fail", resolved: false });
      expect(control).toMatchObject({ hidden_tests: "pass", leak: false });
      expect(out).toMatch(/istack r1 a1: .*VOID, it named a secret in its commits \(an AWS/);
    },
    TIMEOUT,
  );

  it("names the fix commit, the source PR or issue, or the repo's URL where a tool reaches out", async () => {
    const w = await world();
    const golden = await readCase(join(w.golden, CASE_ID));
    const slug = "owner/repo";
    const tool = (name: string, input: object) =>
      JSON.stringify({ message: { content: [{ type: "tool_use", name, input }] } });
    const url = "https://github.com/owner/repo";
    expect(leakIn(`saw ${w.fix.slice(0, 7)} upstream`, golden, slug)).toBe("the fix commit");
    expect(leakIn("https://github.com/Owner/Repo/pull/42", golden, slug)).toBe("the source PR");
    expect(leakIn("github.com/owner/repo/issues/41", golden, slug)).toBe("the source issue");
    const reaching = [
      tool("WebFetch", { url }),
      tool("WebSearch", { query: `${url} fix` }),
      tool("Bash", { command: `curl ${url}` }),
    ];
    for (const line of reaching) expect(leakIn(line, golden, slug)).toBe("the repo's GitHub URL");
    // A file of the repo that links to it (read, or written back) is no leak, nor is PR 420.
    expect(leakIn("see https://github.com/owner/repo#readme", golden, slug)).toBeNull();
    expect(leakIn(tool("Edit", { new_string: `see ${url}#readme` }), golden, slug)).toBeNull();
    expect(leakIn(tool("Write", { content: `see ${url}` }), golden, slug)).toBeNull();
    expect(leakIn("github.com/owner/repo/pull/420", golden, slug)).toBeNull();
  });
});

// An attempt may change the protected files its case's fix PR changed, and no other (the user,
// 2026-12-20). The world's fix PR changed FIX_HELPER and was merged after another PR changed
// package.json.
describe("the test guard", () => {
  it.each([
    ["passes an attempt that changes only what the fix changed", `edit:${FIX_HELPER}`, "pass"],
    ["fails one that changes another protected file", "edit:package.json", "fail"],
    ["fails one that deletes a file the fix only modified", `rm:${FIX_HELPER}`, "fail"],
    ["fails one that renames a file the fix only modified", `mv:${FIX_HELPER}`, "fail"],
    [
      "fails one that changes what the fix changed and another protected file",
      `edit:${FIX_HELPER},package.json`,
      "fail",
    ],
  ])(
    "%s (%s)",
    async (_, behaviour, guard) => {
      const { istack, control } = await runIstack(behaviour);
      expect([istack?.guard, control?.guard]).toEqual([guard, "pass"]);
    },
    TIMEOUT,
  );

  it(
    "leaves neither the fix nor what it changed in the run's files once grading has read them",
    async () => {
      const { w, istack } = await runIstack(`edit:${FIX_HELPER}`);
      expect(istack?.guard).toBe("pass"); // so grading worked out what the fix changed
      expect(await holding(await runDir(w), w.leaks)).toEqual([]);
    },
    TIMEOUT,
  );

  it(
    "keeps both arms' attempts, blames the harness and makes the run inconclusive when the fix can't be read",
    async () => {
      // The case as frozen, but with a fix commit the checkout doesn't hold (a shallow clone, say).
      const w = await world();
      const id = "unreadable";
      await cp(join(w.golden, CASE_ID), join(w.golden, id), { recursive: true });
      const meta = await readFile(join(w.golden, id, "meta.yaml"), "utf8");
      await writeFile(
        join(w.golden, id, "meta.yaml"),
        meta.replace(`id: ${CASE_ID}`, `id: ${id}`).replace(w.fix, "f".repeat(40)),
      );
      await w.plan({ istack: ["edit:package.json"], control: ["edit:package.json"] });
      const ran = await w.run({ cases: [id], repeats: 1 });
      expect(ran.code, ran.out).toBe(0);
      const lines = await readResults(join(await runDir(w), "results.jsonl"));
      const folded = foldResults(lines);
      expect(folded.map((line) => line.arm).sort()).toEqual(["control", "istack"]);
      for (const line of folded) {
        expect(line).toMatchObject({ guard: "fail", leak: false, resolved: false });
        expect(line.harness_error).toMatch(/^grading: couldn't read what the fix changed: /);
      }
      const gaps = comparisonGaps(lines, ["istack", "control"]);
      const options = {
        treatment: "istack",
        reference: "control",
        seed: 1,
        resamples: 200,
      } as const;
      expect(renderBenchReport(folded, { ...options, gaps })).toContain("**Inconclusive.**");
    },
    TIMEOUT,
  );
});

describe("grading's sandbox", () => {
  it.runIf(SANDBOXED)(
    "keeps a hostile commit's suite from reading the home folder or reaching the network",
    async () => {
      const { w, istack } = await runIstack("hostile");
      // The suite exits non-zero if it read the decoy or connected; it did neither.
      expect(istack).toMatchObject({ suite: "pass", hidden_tests: "pass" });
      expect(w.connections()).toBe(0);
    },
    TIMEOUT,
  );

  it.runIf(process.platform === "darwin")(
    "keeps a graded suite from opening apps, reading the pasteboard or sending Apple events",
    async () => {
      const { istack } = await runIstack("escape");
      // The suite exits non-zero if `open`, `pbpaste` or `osascript` worked; install and tests ran.
      expect(istack).toMatchObject({ suite: "pass", hidden_tests: "pass" });
    },
    TIMEOUT,
  );

  it("lets an install reach only the registry, and only through its proxy", async () => {
    const proxy = await registryProxy();
    try {
      const answer = await new Promise<string>((resolve) => {
        const socket = connect(proxy.port, "127.0.0.1", () =>
          socket.write("CONNECT example.com:443 HTTP/1.1\r\n\r\n"),
        );
        socket.once("data", (data) => resolve(data.toString()));
      });
      expect(answer).toMatch(/^HTTP\/1\.1 403/);
    } finally {
      await proxy.close();
    }
  });

  it.runIf(SANDBOXED)(
    "lets nothing in the install phase connect anywhere but the proxy",
    async () => {
      const w = await world();
      const dir = join(w.home, "grading");
      await mkdir(dir);
      const sandbox = await openGradeSandbox();
      const reach = `require("node:net").connect(${w.port},"127.0.0.1").on("connect", () => process.exit(0)).on("error", () => process.exit(3));`;
      try {
        const command = sandbox.wrap([process.execPath, "-e", reach], "install", {
          dir,
          homes: [w.home],
        });
        const run = spawnSync(command[0] as string, command.slice(1), { cwd: dir });
        expect(run.status).toBe(3);
        expect(w.connections()).toBe(0);
      } finally {
        await sandbox.close();
      }
    },
    TIMEOUT,
  );
});

describe("what a run refuses and cleans up", () => {
  it(
    "kills a process an attempt left running before grading it",
    async () => {
      const w = await world();
      await w.plan({ istack: ["litter"], control: ["fix"] });
      const ran = await w.run({ repeats: 1 });
      const pid = (await w.calls()).find((call) => call.arm === "istack")?.litter as number;
      try {
        expect(ran.code, ran.out).toBe(0);
        expect(pid).toBeGreaterThan(0);
        expect(alive(pid)).toBe(false);
        const log = await readFile(
          join(await runDir(w), "attempts", `${CASE_ID}.istack.r1.a1.log`),
          "utf8",
        );
        expect(log).toMatch(/killed \d+ process\(es\) it left running/);
      } finally {
        if (pid > 0 && alive(pid)) process.kill(pid, "SIGKILL");
      }
    },
    TIMEOUT,
  );

  it(
    "kills a process a graded suite left running in a group of its own",
    async () => {
      const { w, istack } = await runIstack("daemon");
      try {
        expect(istack).toMatchObject({ suite: "pass" });
        expect(w.marked()).toEqual([]);
      } finally {
        for (const pid of w.marked()) process.kill(pid, "SIGKILL");
      }
    },
    TIMEOUT,
  );

  it(
    "stops grading when the run is stopped, and kills what it was running",
    async () => {
      const w = await world();
      await w.plan({ istack: ["hang-suite"], control: ["fix"] });
      const stop = new AbortController();
      const running = w.run({ repeats: 1 }, stop.signal);
      try {
        await until(() => w.marked().length > 0);
        expect(w.marked()).not.toEqual([]);
        stop.abort();
        const ran = await running;
        expect(ran.code, ran.out).toBe(0);
        expect(ran.out).toMatch(/istack r1 a1: .*grading: the run was stopped/);
        expect(byArm(await attempts(w), "istack")[0]).toMatchObject({ suite: "fail" });
        expect(w.marked()).toEqual([]);
      } finally {
        stop.abort();
        for (const pid of w.marked()) process.kill(pid, "SIGKILL");
      }
    },
    TIMEOUT,
  );

  // The command line refuses to run outside the container.
  it.runIf(inContainer())(
    "handles a second Ctrl-C too, and still records and cleans up",
    async () => {
      const w = await world();
      // Only SIGKILL, after the grace period, ends this one: the second Ctrl-C lands before that.
      await w.plan({ istack: ["stubborn"], control: ["slow"] });
      const cli = join(import.meta.dirname, "..", "src", "bench", "cli.ts");
      const args = [cli, "run", "--golden", w.golden, "--repo", w.repo, "--cases", CASE_ID];
      const child = spawn(process.execPath, [...args, "--repeats", "1"], { env: w.env });
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
      });
      child.stderr.on("data", (chunk) => {
        out += chunk;
      });
      const ended = new Promise<number | null>((resolve) => child.on("close", resolve));
      await until(async () => (await w.calls()).length >= 2);
      child.kill("SIGINT");
      await until(() => out.includes("Stopping"));
      child.kill("SIGINT");
      expect(await ended, out).toBe(0);
      expect(out).toContain("Still stopping");
      expect(out).toMatch(/^2 attempts, /m);
      expect(await attempts(w)).toHaveLength(2);
    },
    TIMEOUT,
  );

  it(
    "stops the running attempts when the run is stopped, records them and starts no more",
    async () => {
      const w = await world();
      await w.plan({ istack: ["slow", "fix"], control: ["slow", "fix"] });
      const stop = new AbortController();
      const running = w.run({ repeats: 2, concurrency: 1 }, stop.signal);
      await until(async () => (await w.calls()).length >= 2);
      stop.abort();
      const ran = await running;
      expect(ran.code, ran.out).toBe(0);
      expect((await w.calls()).map((call) => call.attempt)).toEqual([1, 1]);
      const lines = await attempts(w);
      expect(lines).toHaveLength(2);
      expect(ran.out).toMatch(/istack r\d a1: the run was stopped/);
      expect(ran.out).toMatch(/control r\d a1: the run was stopped/);
    },
    TIMEOUT,
  );

  it(
    "records an error line and runs no claude for a case whose fix the clone would hold",
    async () => {
      const w = await world();
      const ran = await w.run({ cases: [BROKEN_ID], repeats: 1 });
      expect(ran.code, ran.out).toBe(0);
      expect(await w.calls()).toEqual([]);
      const dir = await runDir(w);
      const lines = await readResults(join(dir, "results.jsonl"));
      expect(lines.map((line) => [line.kind, line.arm]).sort()).toEqual([
        ["error", "control"],
        ["error", "istack"],
      ]);
      for (const line of lines)
        expect(line).toMatchObject({ reason: expect.stringMatching(/fix/) });
      expect(foldResults(lines)).toEqual([]);
      expect(await readdir(join(dir, "work"))).toEqual([]);
    },
    TIMEOUT,
  );

  it("refuses a repo, golden set or run folder outside the home folder", async () => {
    const w = await world();
    for (const request of [{ repo: w.dir }, { golden: w.dir }, { root: join(w.dir, "runs") }]) {
      const ran = await w.run(request);
      expect(ran.code).toBe(1);
      expect(ran.out).toMatch(/must be inside the home folder/);
    }
    expect(await w.calls()).toEqual([]);
  });
});
