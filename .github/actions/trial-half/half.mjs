// A trial with made-up data: one upload stopped half way, then its name again, and a new one.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const { env } = process;
const program = join(dirname(env.RUNNER_WORKSPACE), "_actions/actions/upload-artifact/cf430e030ddbb5b0abf93d22962f4752f3646cd9/dist/upload/index.js");
const dir = join(env.RUNNER_TEMP, "trial");
mkdirSync(dir, { recursive: true });
const say = (...what) => console.log(new Date().toISOString(), ...what);
function upload(name, bytes, killAt) {
  const path = join(dir, name);
  writeFileSync(path, randomBytes(bytes));
  const { GITHUB_OUTPUT: _, GITHUB_STATE: __, ...vars } = env;
  const inputs = { INPUT_NAME: name, INPUT_PATH: path, INPUT_ARCHIVE: "false", INPUT_OVERWRITE: "true", "INPUT_IF-NO-FILES-FOUND": "error", "INPUT_RETENTION-DAYS": "1", "INPUT_COMPRESSION-LEVEL": "0", "INPUT_INCLUDE-HIDDEN-FILES": "false" };
  const child = spawn(process.execPath, [program], { env: { ...vars, ...inputs }, detached: true });
  let killed = false;
  const from = Date.now();
  const read = (chunk) => {
    for (const line of String(chunk).split("\n").filter(Boolean)) if (!/^::|https?:|sig=/.test(line)) say(`   ${name}:`, line.slice(0, 300));
    for (const line of String(chunk).split("\n")) if (/^::(error|warning)/.test(line) && !/https?:|sig=/.test(line)) say(`   ${name}:`, line.slice(2, 400));
    if (killAt && !killed && killAt.test(String(chunk))) {
      killed = true;
      say(`   ${name}: killed here`);
      process.kill(-child.pid, "SIGKILL");
    }
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  return new Promise((done) => child.once("close", (code, signal) => {
    say(`${name}: ${bytes} bytes, ended with ${code ?? signal} after ${Date.now() - from} ms`);
    done(code);
  }));
}
const BIG = 400_000_000;
for (const [what, bytes, at] of [
  ["moving", BIG, /Uploaded bytes [1-9]/],
  ["moved", 1000, /Finished uploading/],
  ["ending", 1000, /Finalizing artifact/],
  ["ending-big", BIG, /Finalizing artifact/],
]) {
  const name = `trial-${what}.bin`;
  await upload(name, bytes, at);
  await upload(name, 1000);
  await upload(name, 1000);
  await upload(`trial-${what}-new.bin`, 1000);
  // Whole before, and stopped at the same place as it is replaced.
  await upload(`trial-${what}-new.bin`, bytes, at);
  await upload(`trial-${what}-new.bin`, 1000);
}
await new Promise((done) => setTimeout(done, 30_000));
for (const what of ["moving", "moved", "ending", "ending-big"]) await upload(`trial-${what}.bin`, 1000);
