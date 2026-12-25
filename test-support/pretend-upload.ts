// What stands in for the program of actions/upload-artifact on the pretend GitHub's machine
// (cloud-github-job.ts), run by the real cloud-send.ts with the inputs it gives: as the real one does with
// `overwrite`, it takes the artifact of that name away before the new one is there. One that didn't get to its
// end keeps its name, unlisted, and every later one of that name is refused (409; actions/upload-artifact, issue
// 839). While the hub's file `upload-stuck` is there it hangs in between, and with `upload-fails` it fails there, as
// often as that says.
import {
  copyFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const { INPUT_NAME: name = "", INPUT_PATH: path = "", PRETEND_UPLOADS: dir = "" } = process.env;
const { INPUT_ARCHIVE, INPUT_OVERWRITE, ACTIONS_RUNTIME_TOKEN } = process.env;
if (INPUT_ARCHIVE !== "false" || INPUT_OVERWRITE !== "true" || !ACTIONS_RUNTIME_TOKEN) {
  process.exit(1);
}
for (const old of readdirSync(dir)) {
  if (!old.startsWith(".") && old.endsWith(`-${name}`)) rmSync(join(dir, old));
}
const half = join(dir, `.half-${name}`);
if (existsSync(half)) process.exit(1);
writeFileSync(half, "");
const [stuck, fails] = [join(dir, "..", "upload-stuck"), join(dir, "..", "upload-fails")];
if (existsSync(fails)) {
  const more = Number(readFileSync(fails, "utf8")) - 1;
  if (more > 0) writeFileSync(fails, `${more}`);
  else rmSync(fails);
  process.exit(1);
}
if (existsSync(stuck)) {
  writeFileSync(`${stuck}-now`, name);
  setInterval(() => {}, 1000);
} else {
  const id = process.hrtime.bigint() / 1000n;
  copyFileSync(path, join(dir, `.${name}`));
  renameSync(join(dir, `.${name}`), join(dir, `${id}-${name}`));
  rmSync(half);
}
