// A trial: stands in for the agent's step. Writes numbered made-up files for so many seconds.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
const [folder, seconds, every, last] = process.argv.slice(2);
const say = (what) => console.log(`${new Date().toISOString()} work: ${what}`);
for (const name of ["SIGINT", "SIGTERM"]) process.on(name, () => { say(`got ${name}`); process.exit(130); });
mkdirSync(folder, { recursive: true, mode: 0o700 });
const until = Date.now() + seconds * 1000;
for (let n = 1; Date.now() < until; n += 1) {
  const body = randomBytes(6e6).toString("base64");
  writeFileSync(`${folder}/next.new`, `${n}\n${body}\n${createHash("sha256").update(body).digest("hex")}\n`);
  renameSync(`${folder}/next.new`, `${folder}/next`);
  say(`made ${n}`);
  await new Promise((done) => setTimeout(done, every * 1000));
}
if (last) writeFileSync(`${folder}/over`, "");
say("ends");
