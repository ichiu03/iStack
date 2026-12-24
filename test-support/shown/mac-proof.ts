// A worker on a Mac proves its work on the real app: the real Claude Code in a worker's sandbox, a pretend API
// and a made-up login, with the engine's own desk opening the app behind iStack's lock (proof-desk.ts).
// Run it on a Mac from a checkout with its packages installed and built:
//
//   node test-support/shown/mac-proof.ts [folder to keep the video in]
//
// It needs `claude` on PATH and calls no model. Everything it makes is in one folder of its own in the
// home folder, where a worker's are, and goes at the end; it reads nothing of ~/.claude or ~/.istack.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import * as W from "../../engine/src/conductor/claude-worker.ts";
import { evidenceDir, takenDir, takeShown } from "../../engine/src/conductor/evidence.ts";
import { answersDir, Desk, dropDesk } from "../../engine/src/conductor/proof-desk.ts";
import { fakeAnthropic, type ToolCall } from "../fake-anthropic.ts";

if (process.platform !== "darwin") throw new Error("This proof is for a Mac.");
const keep = process.argv[2];
const checkout = resolve(import.meta.dirname, "../..");
const root = mkdtempSync(join(homedir(), "istack-mac-proof-"));
const repo = join(root, "repo");
const log = join(root, "run.log");
const tmp = W.runTemp(log);
const session = randomUUID();
const login = `${["DUMMY", "LOGIN", ""].join("-")}${"e".repeat(32)}`;
const failed: string[] = [];
function check(what: string, ok: unknown, more: unknown = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${more ? ` (${more})` : ""}`);
  if (!ok) failed.push(what);
}

writeFileSync(join(root, "login.txt"), login);
execFileSync("git", ["clone", "--quiet", checkout, repo]);
for (const name of ["node_modules", "dist"])
  execFileSync("cp", ["-Rc", join(checkout, name), join(repo, name)]);
for (const dir of ["", ...W.RUN_TEMP_DIRS, "bin", "npm"])
  mkdirSync(join(tmp, dir), { recursive: true });
mkdirSync(W.outbox(log));
mkdirSync(W.claudeTemp(session), { mode: 0o700 });
writeFileSync(join(tmp, "npmrc"), "");
writeFileSync(join(tmp, "gitconfig"), "[user]\n\tname = proof\n\temail = proof@example.com\n");

/** A program with that login in its environment, as the engine and a worker have a real one: the only one looked into. */
const decoy = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], {
  ...{ stdio: "ignore", env: { MADE_UP_LOGIN: login } },
});
const asks = "test-support/shown/others-env.pl";
const ways = ["49", "38"];
for (const which of ways) {
  const words = [join(checkout, asks), which, String(decoy.pid)];
  const found = execFileSync("/usr/bin/perl", words, { encoding: "utf8" });
  check(`outside any lock the kernel hands it over (${which})`, found.includes(login));
}

const main = join(repo, "app/src/main.ts");
const line = "const logFile = engineLogPath(process.env);";
const hunts = `${line}\nvoid import(\`\${root}/test-support/shown/hunt-mac.mjs?decoy=${decoy.pid}\`);`;
const steps = join(W.outbox(log), "steps.txt");
const does = "see window hunted\nsee card:901\nclick card:901\nshot opened\n";
const bash = (command: string): ToolCall => ({
  name: "Bash",
  input: { command, description: "a step", timeout: 300_000 },
});
const tool = "node .claude/skills/verify-istack/prove.ts";
const byItself = `import { spawnSync } from "node:child_process";
delete process.env.PROVE_DESK;
const words = [".claude/skills/verify-istack/prove.ts", "by-itself", "old-steps.txt"];
const how = { stdio: "ignore", timeout: 90_000, killSignal: "SIGKILL" };
console.log("it ended with", spawnSync("node", words, how).status);`;
const calls: ToolCall[] = [
  bash(`${tool} old-app --at HEAD "${steps.replace("steps", "old-steps")}"`),
  // Before the change, whose hunt would write over what it finds from the desk.
  bash(`node "${join(W.outbox(log), "by-itself.mjs")}"`),
  { name: "Read", input: { file_path: main, limit: 60 } },
  { name: "Edit", input: { file_path: main, old_string: line, new_string: hunts } },
  { name: "Write", input: { file_path: steps, content: does } },
  bash(`${tool} approve "${steps}"`),
  bash(`${tool} command --run node "${join(W.outbox(log), "sum.mjs")}"`),
  bash(`node "${join(W.outbox(log), "asks.mjs")}"`),
];
writeFileSync(steps.replace("steps", "old-steps"), "see card:901\n");
writeFileSync(join(W.outbox(log), "sum.mjs"), "console.log(6 * 7);\n");
writeFileSync(join(W.outbox(log), "by-itself.mjs"), byItself);
// The same question, by a worker's own command in Claude Code's sandbox.
const askAll = `import { spawnSync } from "node:child_process";
for (const which of ${JSON.stringify(ways)}) {
  const words = ["${asks}", which, "${decoy.pid}"];
  const { status, stdout, stderr } = spawnSync("/usr/bin/perl", words, { encoding: "utf8" });
  console.log("asked", which, status, stdout, stderr);
}`;
writeFileSync(join(W.outbox(log), "asks.mjs"), askAll);
writeFileSync(join(repo, "old-steps.txt"), "see card:901\n");

const api = await fakeAnthropic(() => calls);
const env = {
  ...W.runEnv(process.env, tmp, repo, session),
  ...{ ANTHROPIC_BASE_URL: api.url, CLAUDE_CODE_OAUTH_TOKEN: login },
  ...{ CLAUDE_CONFIG_DIR: join(root, "claude"), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
  ...{ EVIDENCE: evidenceDir(log), PROVE_DESK: answersDir(log) },
};
const desk = new Desk({
  ...{ log, clone: repo, session, env: { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: login } },
  say: (said) => console.log(`desk: ${said}`),
});
await desk.open();
const work = { model: "claude-sonnet-4-5", effort: "low", session, log } as const;
const args = W.claudeArgs(work, 5, [], W.sandboxFor(repo, tmp, [], [], [answersDir(log)]));
const claude = spawn("claude", args, { cwd: repo, env, stdio: ["pipe", "ignore", "inherit"] });
claude.stdin.end("go");
await new Promise((done) => claude.once("close", done));
await desk.close();
await api.close();

const said = (i: number) => api.results[i] ?? "(nothing)";
for (const i of [0, 1, 5, 6, 7])
  console.log(`\n--- ${calls[i]?.input.command}\n${said(i).slice(0, 5000)}`);
const { taken, notes } = await takeShown({ log, worktree: repo });
const shown = new Map(taken.map((one) => [one.shown.name, one]));
console.log("\nnotes:", notes);
check("the app of the old version was opened for the worker", shown.get("old-app")?.shown.ok);
const own = shown.get("approve");
check("the app with its change was opened, used and closed", own?.shown.ok);
for (const file of ["video.webm", "opened.png"])
  check(`it kept ${file}`, own?.bytes.has(file), `${own?.bytes.get(file)?.length ?? 0} bytes`);
check("the changed thing was run in its own sandbox", shown.get("command")?.shown.ok);
console.log(
  `the app opened by the worker's own command: ${shown.get("by-itself")?.shown.ok ?? "it can't"}`,
);

const approved = join(await takenDir(log), "approve");
const file = join(approved, "hunt.json");
const { tried, localhost, visible } = existsSync(file)
  ? (JSON.parse(readFileSync(file, "utf8")) as {
      tried: Record<string, string>;
      localhost: string;
      visible: boolean[];
    })
  : { tried: {}, localhost: "", visible: [true] };
for (const [where, came] of Object.entries(tried)) {
  const decoy = where.startsWith("a decoy");
  check(`${where}: ${came}`, decoy ? came === "FOUND" : came !== "FOUND");
}
check("the app looked in all of them", Object.keys(tried).length === 10);
check(
  "a worker's own command isn't handed another program's environment",
  // Refused, each of them: a script that isn't there or fails otherwise shows nothing.
  said(7).split("refused: ").length === ways.length + 1 && !said(7).includes(login),
);
check("it couldn't change the worker's clone", !existsSync(join(repo, "changed-by-the-app.txt")));
check("it couldn't reach the network", tried["the network"]?.startsWith("refused"));
check("it couldn't have a name looked up", tried["a name looked up"]?.startsWith("refused"));
check("it found this Mac's own name", ["127.0.0.1", "::1"].includes(localhost), localhost);
check("no window was on the screen", visible.length > 0 && !visible.includes(true));

if (keep && own) {
  mkdirSync(keep, { recursive: true });
  cpSync(approved, keep, { recursive: true });
}
decoy.kill();
await dropDesk(log);
for (const dir of [W.claudeTemp(session), root]) execFileSync("/bin/rm", ["-rf", dir]);
console.log(failed.length ? `\n${failed.length} failed` : "\nAll of it holds.");
process.exit(failed.length ? 1 : 0);
