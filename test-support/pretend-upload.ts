// What stands in for the program of actions/upload-artifact on the pretend GitHub's machine
// (cloud-github-job.ts), run by the real cloud-send.ts with the inputs it gives: as the real one does with
// `overwrite`, it takes the artifact of that name away before the new one is there. While the hub's file
// `upload-stuck` is there it hangs in between.
import { copyFileSync, existsSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { INPUT_NAME: name = "", INPUT_PATH: path = "", PRETEND_UPLOADS: dir = "" } = process.env;
const { INPUT_ARCHIVE, INPUT_OVERWRITE, ACTIONS_RUNTIME_TOKEN } = process.env;
if (INPUT_ARCHIVE !== "false" || INPUT_OVERWRITE !== "true" || !ACTIONS_RUNTIME_TOKEN) {
  process.exit(1);
}
for (const old of readdirSync(dir)) {
  if (old.endsWith(`-${name}`)) rmSync(join(dir, old));
}
const stuck = join(dir, "..", "upload-stuck");
if (existsSync(stuck)) {
  writeFileSync(`${stuck}-now`, name);
  setInterval(() => {}, 1000);
} else {
  const id = process.hrtime.bigint() / 1000n; // higher for a newer one, as GitHub's are
  copyFileSync(path, join(dir, `.${name}`));
  renameSync(join(dir, `.${name}`), join(dir, `${id}-${name}`));
}
