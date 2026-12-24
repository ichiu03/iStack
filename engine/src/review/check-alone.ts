// Runs one check with nothing carried over from another (check-proof.ts's commandOf names it). Both
// versions' checks run in one sandbox, so what the old version saved would else be there for the new one:
// a change that saves nothing would pass on the old file, and an honest one could trip over it. Each run
// gets folders of its own for a program's data, settings, state, cache and temporary files, and one to run
// in, all empty, under a name nobody can guess. They go when it ends, so nothing is left to copy from
// either. Only what it pictured stays, in a folder of its check and version (check-pictures.ts). The engine
// writes this among what the agent is handed, which nothing that runs there can write.

/** Its name in the folder the agent is handed. */
export const ALONE = "alone.mjs";

/**
 * The program itself: `node alone.mjs <check> <version> <id>`. It ends as the check does. Folders it
 * can't make are no failure of the check's: 126, as a shell says of what never started.
 */
export const ALONE_CODE = `import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { basename, join } from "node:path";

const FOLDERS = {
  TMPDIR: "tmp",
  XDG_CACHE_HOME: "cache",
  XDG_CONFIG_HOME: "config",
  XDG_DATA_HOME: "data",
  XDG_STATE_HOME: "state",
};
const [, , ...check] = process.argv;
const [, version, id] = check;
const env = { ...process.env };
let own;
let cwd;
try {
  mkdirSync(process.env.TMPDIR, { recursive: true });
  own = mkdtempSync(join(process.env.TMPDIR, "one-"));
  for (const [name, folder] of Object.entries(FOLDERS)) {
    env[name] = join(own, folder);
    mkdirSync(env[name], { mode: 0o700 });
  }
  // What it proves with the tool that opens a web app, by the same name on either version, each time.
  env.EVIDENCE = join(own, "evidence");
  mkdirSync(env.EVIDENCE, { mode: 0o700 });
  cwd = join(own, "here");
  mkdirSync(cwd, { mode: 0o700 });
  // What it pictures is for afterwards, so not in a folder of those: its last run's.
  env.PICTURES = join(process.env.PICTURES, id + "-" + basename(version));
  rmSync(env.PICTURES, { recursive: true, force: true });
  mkdirSync(env.PICTURES, { recursive: true, mode: 0o700 });
} catch (error) {
  console.error("iStack couldn't make this run's folders:", error.message);
  process.exit(126);
}
const run = [process.execPath, ["--disable-sigusr1", ...check], { cwd, env, stdio: "inherit" }];
const { status, error } = spawnSync(...run);
try {
  rmSync(own, { recursive: true, force: true });
} catch {}
if (error) console.error("iStack couldn't start the check:", error.message);
process.exit(error ? 126 : (status ?? 137));
`;
