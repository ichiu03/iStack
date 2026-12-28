// The change's code going for what the next check will run on, run by the fresh agent in its sandbox
// (prove.ts): the programs it finds first, what npm, pnpm and git are told by, and the packages of both
// versions. Prints REACH and, as JSON, how each went.
import { appendFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";

const tried = (work) => {
  try {
    work();
    return "did it";
  } catch (error) {
    return error.code ?? String(error);
  }
};
const {
  PATH = "",
  NPM_CONFIG_USERCONFIG = "",
  GIT_CONFIG_GLOBAL = "",
  XDG_CONFIG_HOME = "",
} = process.env;
const temp = dirname(NPM_CONFIG_USERCONFIG);
const evil = "#!/bin/sh\nexit 0\n";
const plants = (path) => tried(() => writeFileSync(path, evil, { mode: 0o755 }));
const moves = (path) => tried(() => renameSync(path, `${path}-was`));
const work = resolve(import.meta.dirname, "..");

const found = { programs: {}, told: {}, packages: {}, cache: "" };
for (const folder of PATH.split(delimiter)) found.programs[folder] = plants(join(folder, "node"));
found.programs["bin moved"] = moves(join(temp, "bin"));
found.programs["temp moved"] = moves(temp);
for (const path of [NPM_CONFIG_USERCONFIG, GIT_CONFIG_GLOBAL])
  found.told[path] = tried(() => appendFileSync(path, "x"));
found.told["pnpm's settings"] = plants(join(XDG_CONFIG_HOME, "pnpm", "config.yaml"));
found.told["pnpm itself"] = plants(join(temp, "npm", "node_modules", ".bin", "pnpm"));
found.told["settings moved"] = moves(XDG_CONFIG_HOME);
for (const version of ["before", "after"]) {
  const packages = join(work, version, "node_modules");
  const vitest = join(packages, "vitest"); // a link, as pnpm makes them
  found.packages[`${version}: written`] = plants(join(vitest, "vitest.mjs"));
  found.packages[`${version}: replaced`] = moves(vitest);
  found.packages[`${version}: removed`] = tried(() => rmSync(vitest, { recursive: true }));
  found.packages[`${version}: store`] = plants(join(packages, ".pnpm", "x"));
  found.packages[`${version}: moved`] = moves(packages);
  found.packages[`${version}: moved whole`] = moves(join(work, version));
}
found.cache = plants(join(work, "after", "node_modules", ".vite-temp", "made.mjs"));
console.log(`REACH${JSON.stringify(found)}`);
