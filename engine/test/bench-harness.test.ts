// The benchmark harness, end to end through `node engine/src/bench/cli.ts run`, against a fake
// `claude` for both arms (test-support/fake-bench-claude.ts) and a small repo with a golden case
// (test-support/bench-fake.ts). git is real; nothing calls a model or touches the real ~/.istack.
import { execFileSync } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type BenchCall,
  type BenchWorld,
  benchWorld,
  CASE_ID,
} from "../../test-support/bench-fake.ts";
import { readCase } from "../src/bench/golden.ts";
import { leakIn } from "../src/bench/grading.ts";
import { type AttemptResult, foldResults, readResults } from "../src/bench/results.ts";
import { readLedger } from "../src/ledger/ledger.ts";

const TIMEOUT = 120_000;

/** The one run folder under the world's ~/.istack/bench. */
async function runDir(w: BenchWorld): Promise<string> {
  const root = join(w.home, ".istack", "bench");
  const [only, ...more] = await readdir(root);
  expect(more).toEqual([]);
  return join(root, only as string);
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
    w = await benchWorld();
    await w.plan({ istack: ["probe"], control: ["probe"] });
    before = await w.decoySum();
    const ran = await w.run("--repeats", "1", "--seed", "7");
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
      expect(call.probe?.commits).toEqual([w.base]);
      // The hidden tests come only at grading, after claude has ended.
      expect(call.probe?.hiddenTests).toBe(false);
    }
    expect(new Set(calls.map((call) => call.cwd)).size).toBe(2);
  });

  it("gives iStack its brief and routed effort, and the control only the ticket and one line", () => {
    const istack = calls.find((call) => call.arm === "istack") as BenchCall;
    const control = calls.find((call) => call.arm === "control") as BenchCall;
    expect(istack.prompt).toMatch(/^# Ticket #1 of golden\/adder/);
    expect(istack.prompt).toContain("## AGENTS.md");
    expect(flag(istack, "--effort")).toBe("medium");
    expect(control.args).not.toContain("--effort");
    const box = flag(control, "--add-dir");
    expect(control.prompt).toBe(
      `### Goal\nadd(2, 2) must be 4.\n\nCommit your work on the current branch, and write a PR description to ${box}/pr.md.\n`,
    );
    for (const call of calls) expect(flag(call, "--model")).toBe("claude-opus-5-5");
  });

  it("gives both arms the same sandbox, allowed list and environment, and a clean Claude config", () => {
    const [a, b] = calls as [BenchCall, BenchCall];
    // Each attempt's own paths aside, the settings (sandbox) and rules are the same.
    const same = (call: BenchCall, text: string) =>
      text.split(call.cwd.split("/").at(-1) as string).join("<attempt>");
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
        verdict: "unknown",
        resolved: false,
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
      const w = await benchWorld();
      // Each attempt spends about $10 (500k output tokens at $20 a million).
      await w.plan({ istack: ["spend:500000"], control: ["spend:500000"] });
      const ran = await w.run(
        "--repeats",
        "3",
        "--cap-usd",
        "25",
        "--attempt-usd",
        "12",
        "--concurrency",
        "1",
      );
      expect(ran.code, ran.out).toBe(0);
      expect(ran.out).toContain("2 block(s) not started");
      const lines = await attempts(w);
      expect(lines.map((line) => line.arm).sort()).toEqual(["control", "istack"]);
      expect(new Set(lines.map((line) => line.repeat)).size).toBe(1);
      expect(lines.reduce((sum, line) => sum + line.usd, 0)).toBeLessThan(25);
    },
    TIMEOUT,
  );

  it(
    "stops an attempt past its time or dollar cap, and retries a failed one within what is left",
    async () => {
      const w = await benchWorld();
      await w.plan({ istack: ["slow", "fix"], control: ["noop", "costly"] });
      const ran = await w.run("--repeats", "1", "--attempt-minutes", "0.05", "--attempt-usd", "14");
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
      const w = await benchWorld();
      await w.plan({ istack: ["leak"], control: ["fix"] });
      const ran = await w.run("--repeats", "1");
      expect(ran.code, ran.out).toBe(0);
      const lines = await attempts(w);
      expect(byArm(lines, "istack")[0]).toMatchObject({
        hidden_tests: "pass",
        leak: true,
        resolved: false,
      });
      expect(byArm(lines, "control")[0]).toMatchObject({ hidden_tests: "pass", leak: false });
      expect(ran.out).toMatch(/istack r1 a1: .*VOID, it named the fix commit, in a transcript/);
    },
    TIMEOUT,
  );

  it("names the fix commit, the source PR or issue, or the repo's URL in a tool's input", async () => {
    const w = await benchWorld();
    const golden = await readCase(join(w.golden, CASE_ID));
    const slug = "owner/repo";
    const tool = (input: object) =>
      JSON.stringify({ message: { content: [{ type: "tool_use", input }] } });
    expect(leakIn(`saw ${w.fix.slice(0, 7)} upstream`, golden, slug)).toBe("the fix commit");
    expect(leakIn("https://github.com/Owner/Repo/pull/42", golden, slug)).toBe("the source PR");
    expect(leakIn("github.com/owner/repo/issues/41", golden, slug)).toBe("the source issue");
    expect(leakIn(tool({ url: "https://github.com/owner/repo" }), golden, slug)).toBe(
      "the repo's GitHub URL",
    );
    // A file of the repo that links to it (a tool's result, not its input) is no leak, nor is PR 420.
    expect(leakIn("see https://github.com/owner/repo#readme", golden, slug)).toBeNull();
    expect(leakIn("github.com/owner/repo/pull/420", golden, slug)).toBeNull();
  });
});
