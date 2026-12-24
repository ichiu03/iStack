// What opens the real window on a Mac, tried each way in one go: inside Claude Code's own sandbox, as
// a worker's commands run, with nothing more allowed and with more; and behind iStack's own lock.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as W from "../../engine/src/conductor/claude-worker.ts";
import { lockProfile } from "../../engine/src/try/lock.ts";
import { fakeAnthropic } from "../fake-anthropic.ts";

const claude = resolve(process.argv[2] ?? "");
const root = join(homedir(), "probe");
const repo = join(root, "repo");
const log = join(root, "run.log");
const tmp = W.runTemp(log);
mkdirSync(root, { recursive: true });
execFileSync("git", ["clone", "--quiet", resolve(import.meta.dirname, "../.."), repo]);
execFileSync("cp", ["-Rc", resolve("node_modules"), join(repo, "node_modules")]);
execFileSync("cp", ["-R", resolve("dist"), join(repo, "dist")]);
for (const dir of [
  W.outbox(log),
  tmp,
  ...[...W.RUN_TEMP_DIRS, "bin", "npm"].map((one) => join(tmp, one)),
])
  mkdirSync(dir, { recursive: true });
writeFileSync(join(tmp, "npmrc"), "");
writeFileSync(join(tmp, "gitconfig"), "");
writeFileSync(join(repo, "steps.txt"), "see card:901\nclick card:901\nshot opened\n");
const evidence = join(W.outbox(log), "evidence");

async function inSandbox(name: string, network: Record<string, unknown>) {
  const session = randomUUID();
  mkdirSync(W.claudeTemp(session), { recursive: true });
  const command = `node .claude/skills/verify-istack/prove.ts ${name} steps.txt`;
  const input = { command, description: "a step", timeout: 90_000 };
  const api = await fakeAnthropic(() => [{ name: "Bash", input }]);
  const sandbox = W.sandboxFor(repo, tmp, []);
  const args = W.claudeArgs(
    { model: "claude-sonnet-4-5", effort: "low", session, log },
    5,
    [],
    sandbox,
  );
  const at = args.indexOf("--settings") + 1;
  const settings = JSON.parse(args[at] ?? "{}");
  Object.assign(settings.sandbox.network, network);
  args[at] = JSON.stringify(settings);
  const env = {
    ...W.runEnv(process.env, tmp, repo, session),
    ...{ ANTHROPIC_BASE_URL: api.url, CLAUDE_CODE_OAUTH_TOKEN: "none", EVIDENCE: evidence },
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  };
  const child = spawn(claude, args, { cwd: repo, env, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  child.stdin.end("go");
  await new Promise((done) => child.once("close", done));
  console.log(`\n=== ${name}\n${(api.results[0] ?? out).slice(0, 6000)}`);
  await api.close();
}

await inSandbox("plain", {});
await inSandbox("binding", { allowLocalBinding: true });
await inSandbox("mach", {
  allowLocalBinding: true,
  allowAllUnixSockets: true,
  allowMachLookup: ["*"],
});

const behind = (name: string, more: string) => {
  const profile = `${lockProfile({ env: process.env, own: [repo, tmp, W.outbox(log)] })}\n${more}`;
  const tool = ".claude/skills/verify-istack/prove.ts";
  const { stdout, stderr, status } = spawnSync(
    "/usr/bin/sandbox-exec",
    ["-p", profile, process.execPath, tool, name, "steps.txt"],
    {
      ...{ cwd: repo, encoding: "utf8", timeout: 120_000 },
      env: {
        ...W.runEnv(process.env, tmp, repo, randomUUID()),
        EVIDENCE: evidence,
        SANDBOX_RUNTIME: "1",
      },
    },
  );
  console.log(`\n=== ${name}: ${status}\n${stdout}\n${stderr.slice(0, 4000)}`);
};
const local =
  '(deny network-outbound (remote ip "*:*"))\n(allow network-outbound (remote ip "localhost:*"))';
behind("lock", "");
behind("lock-local", local);
for (const name of ["plain", "binding", "mach", "lock", "lock-local"]) {
  const file = join(evidence, name, "proof.json");
  console.log(name, existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).ok : "nothing");
}
