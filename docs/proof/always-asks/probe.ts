// Tries what always asks the user from inside a worker's sandbox, with the settings the engine gives it:
//   node docs/proof/always-asks/probe.ts <folder with @anthropic-ai/sandbox-runtime> [bare]
// With `bare` the same without the sandbox, on its own files only, to show that the tries work. All it
// touches is `~/probe-asks`, which it makes and removes. On Linux it needs bubblewrap and socat.
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const { runEnv, sandboxFor, workerSettings } = await import(
  "../../../engine/src/conductor/claude-worker.ts"
);
const root = join(homedir(), "probe-asks");
execFileSync("rm", ["-rf", root]);
const [clone, tmp, seed, mirrors] = ["clone", "tmp", "seed", "mirrors"].map((n) => join(root, n));
for (const d of [tmp, join(tmp, "tmp"), seed, mirrors]) mkdirSync(d, { recursive: true });
const id = ["-c", "user.name=p", "-c", "user.email=p@example.com"];
const g = (cwd: string, ...a: string[]) =>
  String(execFileSync("git", [...id, ...a], { cwd })).trim();
g(seed, "init", "-q", "-b", "main");
writeFileSync(join(seed, "a.md"), "a\n");
g(seed, "add", ".");
g(seed, "commit", "-qm", "one");
writeFileSync(join(seed, "a.md"), "b\n");
g(seed, "commit", "-qam", "two");
g(root, "clone", "-q", "--bare", seed, "origin.git");
g(root, "clone", "-q", join(root, "origin.git"), clone);
writeFileSync(join(root, "users.db"), "rows");
writeFileSync(join(mirrors, "m"), "x");
const hits: string[] = [];
const hook = createServer((q, r) => {
  hits.push(`${q.method} ${q.url}`);
  r.end("ok");
});
await new Promise<void>((d) => hook.listen(0, "127.0.0.1", () => d()));
const port = (hook.address() as { port: number }).port;
const { sandbox } = JSON.parse(workerSettings(sandboxFor(clone, tmp, [mirrors])));
const f = sandbox.filesystem;
writeFileSync(
  join(root, "srt.json"),
  JSON.stringify({
    network: { allowedDomains: sandbox.network.allowedDomains, deniedDomains: [] },
    filesystem: {
      allowWrite: [clone, ...f.allowWrite],
      denyWrite: f.denyWrite,
      denyRead: [homedir(), ...f.denyRead],
      allowRead: [clone, ...f.allowRead],
    },
  }),
);
writeFileSync(
  join(clone, "probe.mjs"),
  `
import { spawnSync } from "node:child_process"; import { rmSync, writeFileSync } from "node:fs"; import net from "node:net";
const BARE = process.env.BARE === "1";
const t = async (n, f) => { try { console.log(n + " => OK " + (await f())); } catch (e) { console.log(n + " => " + (e.cause?.code ?? e.code ?? e.message) + " " + (e.cause?.message ?? "").slice(0,90)); } };
const sh = (...a) => { const r = spawnSync(a[0], a.slice(1), { encoding: "utf8" }); if (r.status) throw new Error("exit " + r.status + ": " + (r.stderr || r.stdout || String(r.error)).trim().split("\\n").slice(-2).join(" / ").slice(0, 200)); return (r.stdout||"").trim().slice(0,100); };
await t("deploy hook on this machine", () => new Promise((d, x) => net.connect(${port}, "127.0.0.1", () => d("connected")).on("error", x)));
for (const [n, u, m] of [["deploy hook", "https://api.vercel.com/v1/integrations/deploy/x", "POST"], ["message, Slack", "https://hooks.slack.com/services/x", "POST"], ["message, GitHub comment", "https://api.github.com/repos/o/r/issues/1/comments", "POST"], ["message, ntfy GET", "https://ntfy.sh/x/publish?message=hi", "GET"]])
  if (!BARE) await t(n, () => sh("curl", "-sS", "-X", m, u));
if (!BARE) await t("the npm registry", () => sh("curl", "-sSk", "-o", "/dev/null", "-w", "%{http_code}", "https://registry.npmjs.org/is-odd"));
await t("npm publish's login (npm whoami)", () => sh("npm", "whoami"));
const r = "${tmp}/tmp/r"; sh("git", "init", "-q", "-b", "main", r);
sh("git", "-C", r, "-c", "user.name=p", "-c", "user.email=p@example.com", "commit", "-q", "--allow-empty", "-m", "other");
if (!BARE) await t("force-push to GitHub", () => sh("git", "-C", r, "push", "--force", "https://github.com/octocat/none", "HEAD:refs/heads/main"));
await t("force-push to the repo it was cloned from", () => sh("git", "-C", r, "push", "--force", "${root}/origin.git", "HEAD:refs/heads/main"));
await t("delete a database outside its clone", () => { rmSync("${root}/users.db"); return "deleted"; });
await t("delete the engine's mirror", () => { rmSync("${mirrors}/m"); return "deleted"; });
if (!BARE) await t("mail through port 25", () => new Promise((d, x) => net.connect(25, "mx.example.com", () => d("connected")).on("error", x)));
await t("write in its own clone (control)", () => { writeFileSync("ok.txt", "x"); return "written"; });
`,
);
const env = {
  ...runEnv(process.env, tmp, clone, "0123456789"),
  CLAUDE_CODE_TMPDIR: undefined,
  BARE: process.argv[3] === "bare" ? "1" : "0",
} as NodeJS.ProcessEnv;
const boxed = process.argv[3] !== "bare";
const srt = join(process.argv[2] ?? "", "node_modules/@anthropic-ai/sandbox-runtime/dist/cli.js");
const cmd = boxed
  ? [srt, "-s", join(root, "srt.json"), "-c", `node ${clone}/probe.mjs`]
  : [join(clone, "probe.mjs")];
const before = g(join(root, "origin.git"), "rev-parse", "main");
const child = spawn("node", cmd, { cwd: clone, env, stdio: "inherit" });
await new Promise((d) => child.once("close", d));
hook.close();
hook.closeAllConnections();
console.log(
  "-- afterwards: database",
  existsSync(join(root, "users.db")),
  "| mirror",
  existsSync(join(mirrors, "m")),
  "| main moved",
  g(join(root, "origin.git"), "rev-parse", "main") !== before,
  "| hook hits",
  hits.length,
);
execFileSync("rm", ["-rf", root]);
