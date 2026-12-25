// A trial: uploads <folder>/next whenever it changed, under two names in turn, until it is told to end.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const { INPUT_FOLDER: folder, INPUT_PREFIX: prefix, RUNNER_WORKSPACE } = process.env;
const say = (what) => console.log(`${new Date().toISOString()} loop: ${what}`);
const upload = join(RUNNER_WORKSPACE, "../_actions/actions/upload-artifact",
  "cf430e030ddbb5b0abf93d22962f4752f3646cd9/dist/upload/index.js");
say(`pid ${process.pid}, upload program there: ${existsSync(upload)}, token there: ${Boolean(process.env.ACTIONS_RUNTIME_TOKEN)}`);
mkdirSync(join(folder, "own"), { recursive: true });
writeFileSync(join(folder, "token-hash"), createHash("sha256").update(process.env.ACTIONS_RUNTIME_TOKEN ?? "").digest("hex"));
let told = false;
for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => { say(`got ${name}`); told = true; });
process.on("exit", (code) => say(`exits with ${code}`));
const send = (name) => new Promise((done) => {
  const path = join(folder, "own", name);
  copyFileSync(join(folder, "next"), path);
  const env = { ...process.env, INPUT_NAME: name, INPUT_PATH: path, INPUT_ARCHIVE: "false", INPUT_OVERWRITE: "true",
    "INPUT_IF-NO-FILES-FOUND": "error", "INPUT_RETENTION-DAYS": "1", "INPUT_COMPRESSION-LEVEL": "0", "INPUT_INCLUDE-HIDDEN-FILES": "false" };
  for (const own of ["GITHUB_OUTPUT", "GITHUB_STATE"]) delete env[own];
  const child = spawn(process.execPath, [upload], { env, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let out = "";
  for (const from of [child.stdout, child.stderr]) from.on("data", (data) => { out += data; });
  child.on("close", (code) => { if (code) say(`upload said: ${out.slice(-600)}`); done(code); });
});
let [last, turn] = ["", 0];
while (!told) {
  const now = existsSync(join(folder, "next")) ? readFileSync(join(folder, "next"), "utf8").split("\n")[0] : "";
  if (now && now !== last) {
    const [from, name] = [Date.now(), `${prefix}-${turn % 2 ? "b" : "a"}.made-up`];
    const code = await send(name);
    say(`sent ${now} as ${name}: exit ${code} in ${Date.now() - from} ms`);
    if (code === 0) [last, turn] = [now, turn + 1];
  }
  if (existsSync(join(folder, "over"))) { say("saw the end"); break; }
  await new Promise((done) => setTimeout(done, 500));
}
