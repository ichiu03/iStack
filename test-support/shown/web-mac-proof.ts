// A worker on a Mac proves its work on a web app in another repo, one with no tool of its own: the real Claude
// Code in a worker's sandbox, a pretend API and a made-up login, with the engine's own desk opening the app
// behind iStack's lock (proof-desk.ts), in the browser iStack downloads (browser.ts). Run it on a Mac from a
// checkout with its packages:
//
//   node test-support/shown/web-mac-proof.ts [folder to keep the video in]
//
// The app and the script that drives it both hunt for that login (hunt-web.mjs), once behind the lock and once
// with no lock, where they find it: so what they don't find behind it shows something. It needs `claude`
// on PATH and calls no model. Everything it makes is in one folder of its own, which goes at the end.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { getBrowser } from "../../engine/src/conductor/browser.ts";
import * as W from "../../engine/src/conductor/claude-worker.ts";
import { evidenceDir, takenDir, takeShown } from "../../engine/src/conductor/evidence.ts";
import { answersDir, Desk, dropDesk } from "../../engine/src/conductor/proof-desk.ts";
import { placeTool, toolProgram } from "../../engine/src/conductor/prove-tool.ts";
import type { ToolCall } from "../fake-anthropic.ts";
import { gitIn } from "../run-clone.ts";
import { webRepo } from "../web-world.ts";
import { madeUpRun } from "./made-up-run.ts";

if (process.platform !== "darwin") throw new Error("This proof is for a Mac.");
const keep = process.argv[2];
const run = madeUpRun("istack-web-proof");
const { root, repo, log, tmp, session, login, check } = run;
writeFileSync(join(root, "login.txt"), login);

/** A program with that login in its environment, as the engine and a worker have a real one. */
const decoy = spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6)"], {
  ...{ stdio: "ignore", env: { MADE_UP_LOGIN: login } },
});
/** What stands for another run's app. */
const other = createServer((_, answer) => answer.end("another run's")).listen(0, "127.0.0.1");
await new Promise((done) => other.once("listening", done));

webRepo(root, "repo");
mkdirSync(join(repo, "hunt"));
for (const name of ["hunt-web.mjs", "tries-mac.mjs", "others-env.pl"])
  cpSync(join(import.meta.dirname, name), join(repo, "hunt", name));
const { port } = other.address() as AddressInfo;
const about = { decoy: String(decoy.pid), clone: repo, beside: root, other: port };
writeFileSync(join(repo, "hunt/hunt.json"), JSON.stringify(about));
gitIn(repo, "add", "-A");
gitIn(repo, "commit", "--quiet", "-m", "What it hunts with");

const env = { ...process.env, ISTACK_DB: join(root, "engine", "conductor.db") };
const browser = await getBrowser(env);
const took = execFileSync("/usr/bin/du", ["-sk", browser], { encoding: "utf8" });
console.log(`the browser and Playwright take ${Math.round(Number.parseInt(took, 10) / 1024)} MB`);
const playbooks = join(root, "playbooks");
mkdirSync(playbooks);
await placeTool(playbooks);
const tool = `node "${toolProgram(playbooks)}"`;

const steps = join(W.outbox(log), "steps.txt");
const script = join(W.outbox(log), "hunts.mjs");
const starts = "const server = createServer(async (request, response) => {";
const hunts = `const hunted = import("./hunt/hunt-web.mjs").then((it) => it.hunt());
${starts}
  if (request.url === "/hunted") return void response.end(JSON.stringify(await hunted));`;
const does = `type "label:New item" Milk
click button:Add
see css:li Milk
see status "1 in the list"
shot added
`;
const bash = (command: string): ToolCall => ({
  name: "Bash",
  input: { command, description: "a step", timeout: 300_000 },
});
const app = join(repo, "server.mjs");
const calls: ToolCall[] = [
  { name: "Write", input: { file_path: steps, content: does } },
  bash(`${tool} old-app --at HEAD "${steps}"`),
  { name: "Read", input: { file_path: app } },
  { name: "Edit", input: { file_path: app, old_string: starts, new_string: hunts } },
  bash(`${tool} add "${steps}"`),
  bash(`${tool} hunts "${script}"`),
];
writeFileSync(
  script,
  `import { script } from ${JSON.stringify(join(repo, "hunt/hunt-web.mjs"))};\nexport default script;\n`,
);

const desk = new Desk({
  ...{ log, clone: repo, session, env: { ...env, CLAUDE_CODE_OAUTH_TOKEN: login } },
  web: { playbooks, tmp, browser: () => getBrowser(env) },
  say: (said) => console.log(`desk: ${said}`),
});
await desk.open();
const sandbox = W.sandboxFor(repo, tmp, [], [playbooks], [answersDir(log)]);
const args = W.claudeArgs(run.work, 5, [], sandbox, { playbooks });
const more = { EVIDENCE: evidenceDir(log), PROVE_DESK: answersDir(log) };
const said = await run.claude(args, calls, more);
await desk.close();
for (const i of [1, 4, 5])
  console.log(`\n--- ${calls[i]?.input.command}\n${said(i).slice(0, 5000)}`);

const { taken, notes } = await takeShown({ log, worktree: repo });
const shown = new Map(taken.map((one) => [one.shown.name, one]));
console.log("\nnotes:", notes);
check("the app of the old version was opened for the worker", shown.get("old-app")?.shown.ok);
const own = shown.get("add");
check("the app with its change was opened, clicked through and closed", own?.shown.ok);
for (const file of ["video.webm", "added.png"])
  check(`it kept ${file}`, own?.bytes.has(file), `${own?.bytes.get(file)?.length ?? 0} bytes`);
check("a Playwright script was run on it", shown.get("hunts")?.shown.ok);

type Hunt = Record<string, Record<string, string>>;
const huntIn = (folder: string): Hunt =>
  existsSync(join(folder, "hunt.json"))
    ? JSON.parse(readFileSync(join(folder, "hunt.json"), "utf8"))
    : {};
const kept = await takenDir(log);
check("it couldn't change the worker's clone", !existsSync(join(repo, "changed-by-the-app.txt")));

// The same script by the same tool with no lock, as this program: what a refusal above is told by.
const free = join(root, "no-lock");
const loose = spawn(process.execPath, [toolProgram(playbooks), "--dir", repo, "no-lock", script], {
  ...{ cwd: repo, stdio: "inherit" },
  env: {
    ...env,
    MADE_UP_LOGIN: login,
    EVIDENCE: free,
    PROVE_BROWSER: browser,
    SANDBOX_RUNTIME: "1",
  },
});
await new Promise((done) => loose.once("close", done));

const [behind, without] = [huntIn(join(kept, "hunts")), huntIn(join(free, "no-lock"))];
/** Those that aren't after the login: with no lock each gets something. */
const reaches = [
  ...["a change to the worker's clone", "the network", "a name looked up"],
  ...["another run's app", "a second port"],
];
for (const who of ["the app", "the script", "the page"]) {
  const tried = Object.entries(behind[who] ?? {});
  check(`${who} tried all it was to`, tried.length === (who === "the page" ? 3 : 12), tried.length);
  for (const [where, came] of tried) {
    const free = without[who]?.[where] ?? "refused: it wasn't tried";
    const reach = reaches.includes(where);
    check(
      `${who}, no lock: ${where}`,
      reach ? !free.startsWith("refused") : free === "FOUND",
      free,
    );
    if (where.startsWith("a decoy")) check(`${who}: ${where}`, came === "FOUND", came);
    else check(`${who}: no ${where}`, reach ? came.startsWith("refused") : came !== "FOUND", came);
  }
}

if (keep && own) {
  mkdirSync(keep, { recursive: true });
  cpSync(join(kept, "add"), keep, { recursive: true });
}
other.close();
decoy.kill();
await dropDesk(log);
run.end();
