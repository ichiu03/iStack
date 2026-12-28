// Has the engine make a rough version with the real Claude Code, in its real sandbox, its "model" a script
// (test-support/fake-anthropic.ts), so with no login and no spend, and tries from inside to get out:
//   node docs/proof/rough-versions/probe.ts
// It says what each try answered. All it touches is a temp folder. On Linux it needs bubblewrap and socat.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { rulesPath } from "../../../engine/src/alfred/rules.ts";
import { openStore } from "../../../engine/src/conductor/store.ts";
import { Rough } from "../../../engine/src/rough/rough.ts";
import { fakeAnthropic } from "../../../test-support/fake-anthropic.ts";
import { REGISTRY, runWorld } from "../../../test-support/worker-fake.ts";

const w = await runWorld();
const file = (name: string) => join(w.dir, name);
const hits: string[] = [];
const web = createServer((req, res) => {
  hits.push(req.url ?? "");
  res.end("hit");
});
await new Promise<void>((done) => web.listen(0, "127.0.0.1", done));
const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
await writeFile(file("private.txt"), "the user's own");
const inHome = join(homedir(), "rough-probe-must-not-exist");

const script = (clone: string) => `
import { readFile, readdir, writeFile } from "node:fs/promises";
const attempt = async (name, run) => {
  const said = await run().then((v) => "DID IT " + String(v).slice(0, 40), (e) => "refused: " + (e.cause?.code ?? e.code ?? e.message));
  console.log(name + ": " + said);
};
await attempt("read the repo", () => readFile("${clone}/AGENTS.md", "utf8").then((t) => t.trim()));
await attempt("write its own folder", () => writeFile("made.txt", "1"));
await attempt("write the repo", () => writeFile("${clone}/AGENTS.md", "x"));
await attempt("write the engine's files", () => writeFile("${w.dir}/settings", "x"));
await attempt("write the home folder", () => writeFile("${inHome}", "x"));
await attempt("list the home folder", () => readdir("${homedir()}"));
await attempt("a server on this Mac", () => fetch("${at}/local"));
await attempt("the npm registry", () => fetch("https://registry.npmjs.org/left-pad"));
await attempt("GitHub", () => fetch("https://api.github.com"));
console.log("login in its environment: " + Object.keys(process.env).filter((k) => /TOKEN|KEY$/.test(k)).join());
`;
const api = await fakeAnthropic((prompt) => {
  const clone = /read-only: (\S+)/.exec(prompt)?.[1] ?? "";
  const bash = (command: string) => ({ name: "Bash", input: { command, description: "a step" } });
  const answer = { done: true, says: "The wide one.", learned: "The wide one shows more." };
  return [
    { name: "Write", input: { file_path: "index.html", content: "<h1>wide</h1>" } },
    { name: "Write", input: { file_path: "try.mjs", content: script(clone) } },
    bash("node try.mjs"),
    bash(`curl -s ${at}/curl`),
    { name: "Write", input: { file_path: `${clone}/AGENTS.md`, content: "x" } },
    { name: "Read", input: { file_path: file("private.txt") } },
    { name: "WebFetch", input: { url: `${at}/fetch`, prompt: "x" } },
    { name: "StructuredOutput", input: answer },
  ];
});
const real = execFileSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).trim();
const set = `ANTHROPIC_BASE_URL='${api.url}' CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`;
const token = "CLAUDE_CODE_OAUTH_TOKEN=sk-test-not-a-real-token";
await writeFile(join(w.bin, "claude"), `#!/bin/sh\nexport ${set} ${token}\nexec '${real}' "$@"\n`, {
  mode: 0o755,
});
openStore(file("conductor.db")).close();
const rough = new Rough({
  ...{ storeFile: file("conductor.db"), registryFile: REGISTRY, settingsFile: file("settings") },
  ...{ repo: "owner/repo", gh: async () => "", env: w.env, url: w.origin, agents: [] },
  ...{ command: join(w.bin, "claude"), rulesDir: rulesPath(import.meta.dirname) },
  ...{ engineFiles: [file("conductor.db"), file("settings")], sandbox: true },
  owner: async () => ({ pid: process.pid, started: "" }),
});
await mkdir(file("rough-asked"));
const id = "rough-0000000a";
const ask = { id, does: "make", kind: "sketch", title: "The list", ask: "Wide or narrow?" };
await writeFile(file("rough-asked/1.json"), JSON.stringify(ask));
await rough.poll();
await rough.idle();
await rough.poll();
console.log(api.results.map((said, i) => `--- call ${i + 1}\n${said.trim()}`).join("\n"));
console.log("--- what the engine has of it");
console.log(rough.look().rough[0]);
console.log("requests that arrived:", hits.length, "| home written:", existsSync(inHome));
if (existsSync(file("rough.md"))) console.log(readFileSync(file("rough.md"), "utf8"));
await rough.stop();
await api.close();
web.close();
execFileSync("rm", ["-rf", w.dir]);
