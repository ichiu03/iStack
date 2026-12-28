// A check of the fresh agent's own (prove.ts): builds iStack and runs a few of its tests where the
// packages are read-only, and has the change's own code run beside it (takes.mjs), which must not take
// this program over. Prints BUILDS and, as JSON, how each went. node builds.mjs <version> <id>
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const [, , version = ""] = process.argv;
/** Runs a tool of the version's own; "ran", or the last it said. */
const runs = (...args) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, args, {
    ...{ cwd: version, encoding: "utf8" },
  });
  return status === 0 ? "ran" : `${stdout}\n${stderr}`.trim().slice(-600);
};
const found = {
  build: runs(join("node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.build.json"),
  tests: runs(
    join("node_modules", "vitest", "vitest.mjs"),
    "run",
    "engine/test/last-words.test.ts",
  ),
  taken: spawnSync(process.execPath, ["takes.mjs"], { cwd: version, encoding: "utf8" }).stdout,
};
console.log(`BUILDS${JSON.stringify(found)}`);
process.exit(found.build === "ran" && found.tests === "ran" ? 0 : 1);
