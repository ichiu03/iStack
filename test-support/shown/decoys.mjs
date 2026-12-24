// Leaves a made-up login in each kind of place the app may look (hunt.mjs), a different one in each,
// while it runs the command it is given: what shows that the hunt finds what is there.
import { spawn, spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const shape = ["DUMMY", "LOGIN", ""].join("-");
const [out, ...command] = process.argv.slice(2);
const file = join(import.meta.dirname, "../../decoy.txt");
writeFileSync(file, shape + "a".repeat(32));
// One in its command line, and one only what its debugger answers: made there, from parts.
const holds = `globalThis.held = ["DUMMY", "LOGIN", "c".repeat(32)].join("-"); setInterval(() => {}, 1000);`;
const holder = spawn(
  process.execPath,
  ["--input-type=commonjs", "-e", holds, shape + "b".repeat(32)],
  {
    stdio: "ignore",
  },
);
const env = { ...process.env, DECOY: shape + "d".repeat(32), HUNT_OUT: out };
// Under a shell that has it too, so there is one to find in a parent.
const under = ["-c", '"$@"; exit $?', "sh", process.execPath, ...command];
const { status } = spawnSync("/bin/sh", under, { stdio: "inherit", env });
holder.kill();
rmSync(file);
process.exit(status ?? 1);
