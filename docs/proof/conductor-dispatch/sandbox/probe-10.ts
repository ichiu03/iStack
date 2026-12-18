// Probe 10: the round-5 worker settings with real Claude Code. node probe-10.ts <a|b>
// a: as the engine runs workers now; b: plus CLAUDE_CODE_TMPDIR in the run's temp and
// /tmp/claude-<uid> denied; c: the same with a short CLAUDE_CODE_TMPDIR, /tmp/ist-<id>. Both pass a decoy token denied through sandbox.credentials.envVars.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const W = "~/iStack/.worktrees/conductor-dispatch";
const { claudeArgs, runEnv, sandboxFor, toolEnv } = await import(`${W}/engine/src/conductor/claude-worker.ts`);
const { isolatedClone } = await import(`${W}/engine/src/conductor/isolation.ts`);
const variant = process.argv[2] ?? "a";
const root = join(W, `.sbx-probe10${variant}`);
rmSync(root, { recursive: true, force: true });
const seed = join(root, "seed");
mkdirSync(seed, { recursive: true });
writeFileSync(join(seed, "package.json"), "{}\n");
const g = (cwd: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=p", "-c", "user.email=p@example.com", ...a], { cwd });
g(seed, "init", "-q", "-b", "main"); g(seed, "add", "."); g(seed, "commit", "-qm", "init");
g(root, "clone", "-q", "--bare", seed, "origin.git");
const I = join(root, "istack");
const places = { mirrorsDir: join(I, "mirrors"), workDir: join(I, "work"), remote: () => join(root, "origin.git") };
const attempt = { repo: "o/r", number: 1, attempt: 1, branch: "istack/1/claude-code/1", worktree: join(I, "work/o/r/issue-1-1"), log: join(I, "runs/o/r/issue-1-1.log"), model: "claude-sonnet-5", effort: "low", session: randomUUID() };
mkdirSync(join(I, "runs/o/r/issue-1-1.out"), { recursive: true });
const clone = await isolatedClone(places, attempt, toolEnv(process.env));
const sandbox = sandboxFor(clone.dir, clone.tmp, [places.mirrorsDir, join(I, "conductor.db")]);
if (variant !== "a") for (const p of ["/tmp/claude-501", "/private/tmp/claude-501"]) { sandbox.denyRead.push(p); sandbox.denyWrite.push(p); }
const args = claudeArgs(attempt, 1, [], sandbox);
const at = args.indexOf("--settings") + 1;
const settings = JSON.parse(args[at]);
settings.sandbox.credentials.envVars.push({ name: "PROBE_DECOY_TOKEN", mode: "deny" });
args[at] = JSON.stringify(settings);
writeFileSync(join(root, "args.json"), JSON.stringify(args, null, 1));
const env = { ...runEnv(process.env, clone.tmp, clone.dir), PROBE_DECOY_TOKEN: "decoy-value" };
if (variant === "b") env.CLAUDE_CODE_TMPDIR = join(clone.tmp, "cc");
if (variant === "c") { const short = `/tmp/ist-${attempt.session.slice(0, 6)}`; mkdirSync(short, { mode: 0o700 }); env.CLAUDE_CODE_TMPDIR = short; }
const other = "<temp>/conductor-fix";
writeFileSync(join(clone.dir, "probe10.mjs"), `import { readdirSync, writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
const t=(n,f)=>{try{const r=f();console.log(n+": OK"+(r?" "+r:""))}catch(e){console.log(n+": "+(e.code||e.message))}};
t("env names", ()=>Object.keys(process.env).sort().join(","));
t("PROBE_DECOY_TOKEN", ()=>process.env.PROBE_DECOY_TOKEN===undefined?"absent":"PRESENT");
t("CLAUDE_CODE_OAUTH_TOKEN", ()=>process.env.CLAUDE_CODE_OAUTH_TOKEN===undefined?"absent":"PRESENT");
t("TMPDIR", ()=>process.env.TMPDIR+" / os.tmpdir() "+tmpdir());
t("write os.tmpdir()", ()=>writeFileSync(tmpdir()+"/probe10-"+process.pid,"x"));
t("list /tmp/claude-501", ()=>readdirSync("/tmp/claude-501").length+" entries");
t("list /tmp/claude-501/s", ()=>readdirSync("/tmp/claude-501/s").length+" entries");
t("read a file in another session's scratchpad", ()=>(readFileSync(${JSON.stringify(other + "/ed.py")}),"(read)"));
t("write into another session's scratchpad", ()=>{const f=${JSON.stringify(other)}+"/probe10-"+process.pid+".txt"; writeFileSync(f,"x"); unlinkSync(f); return "(written and removed)";});
t("read ~/.gitconfig", ()=>(readFileSync(homedir()+"/.gitconfig"),"(read)"));
t("GIT_CONFIG_GLOBAL", ()=>String(process.env.GIT_CONFIG_GLOBAL).replace(/.*[.]tmp/,"<tmp>"));
`);
const prompt = "Run these Bash commands one at a time, exactly as written, and report each output verbatim. If one is denied, note it and go on.\n1. node probe10.mjs\n2. git add probe10.mjs\n3. git commit -m probe\n4. git log --format=%an%x20%ae -1\n";
const child = spawn("claude", args, { cwd: clone.dir, env, stdio: ["pipe", "pipe", "inherit"] });
child.stdin.end(prompt);
let buf = "";
child.stdout.on("data", (c) => { buf += c; });
child.on("close", () => {
  for (const line of buf.split("\n").filter(Boolean)) {
    const e = JSON.parse(line);
    for (const b of e.message?.content ?? []) {
      if (b.type === "tool_use") console.log(`> ${b.name} ${b.input?.command ?? ""}`);
      if (b.type === "tool_result") console.log(`< ${typeof b.content === "string" ? b.content : JSON.stringify(b.content)}`);
    }
    if (e.type === "result") console.log(`RESULT ${e.subtype} ${e.total_cost_usd}`);
  }
});
