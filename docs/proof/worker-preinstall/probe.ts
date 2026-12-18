// Probe: a sandboxed worker's `pnpm test` and `pnpm lint` against its clone, with and without the
// engine's pre-install. node probe.ts <with|without> <worktree>
// A real run's clone of this repo (isolatedClone, from a bare copy of the worktree's HEAD), the
// pre-install (with) or none (without), then real headless Claude Code with the engine's own
// claudeArgs, runEnv and sandbox, told to run two commands and report their ends.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [variant = "with", W = process.cwd()] = process.argv.slice(2);
const { claudeArgs, runEnv, sandboxFor, toolEnv, workerScripts } = await import(
  `${W}/engine/src/conductor/claude-worker.ts`
);
const { isolatedClone } = await import(`${W}/engine/src/conductor/isolation.ts`);
const { preinstall } = await import(`${W}/engine/src/conductor/claude-adapter.ts`);
const root = join(W, `.sbx-preinstall-${variant}`);
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
execFileSync("git", ["clone", "-q", "--bare", W, join(root, "origin.git")]);
const I = join(root, "istack");
const places = {
  mirrorsDir: join(I, "mirrors"),
  workDir: join(I, "work"),
  remote: () => join(root, "origin.git"),
};
const attempt = {
  repo: "o/r",
  number: 1,
  attempt: 1,
  branch: "istack/1/claude-code/1",
  worktree: join(I, "work/o/r/issue-1-1"),
  log: join(I, "runs/o/r/issue-1-1.log"),
  model: "claude-sonnet-5",
  effort: "low",
  session: randomUUID(),
};
mkdirSync(join(I, "runs/o/r/issue-1-1.out"), { recursive: true });
const clone = await isolatedClone(places, attempt, toolEnv(process.env));
const env = runEnv(process.env, clone.tmp, clone.dir, attempt.session);
const said = variant === "with" ? await preinstall(clone.dir, env) : "no pre-install";
console.log(`pre-install: ${said}`);
const sandbox = sandboxFor(clone.dir, clone.tmp, [places.mirrorsDir]);
const scripts = workerScripts(["test", "test:alfred", "lint", "format", "dupes", "build"]);
const args = claudeArgs(attempt, 1, scripts, sandbox);
const prompt = [
  "Run these Bash commands one at a time, exactly as written. For each, report its exit status",
  "and the last 8 lines of its output verbatim. If one is denied, say so and go on.",
  "1. pnpm lint",
  "2. pnpm test engine/test/registry.test.ts",
  "",
].join("\n");
const child = spawn("claude", args, { cwd: clone.dir, env, stdio: ["pipe", "pipe", "inherit"] });
child.stdin.end(prompt);
let buf = "";
child.stdout.on("data", (c) => {
  buf += c;
});
child.on("close", (code) => {
  const out: string[] = [];
  for (const line of buf.split("\n").filter(Boolean)) {
    const e = JSON.parse(line);
    for (const b of e.message?.content ?? []) {
      if (b.type === "tool_use") out.push(`> ${b.name} ${b.input?.command ?? ""}`);
      if (b.type === "tool_result") {
        const text = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        out.push(text.split("\n").slice(-12).join("\n"));
      }
    }
    if (e.type === "result") out.push(`result: ${e.subtype}, $${e.total_cost_usd?.toFixed(2)}`, e.result);
  }
  out.push(`claude exited ${code}`);
  const text = out.join("\n").replaceAll(root, "<probe>").replaceAll(process.env.HOME ?? "~", "~");
  writeFileSync(join(W, "docs/proof/worker-preinstall", `probe-${variant}.txt`), `${said}\n${text}\n`);
  rmSync(root, { recursive: true, force: true });
  rmSync(`/tmp/ist-${attempt.session.slice(0, 8)}`, { recursive: true, force: true });
});
