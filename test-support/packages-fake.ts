// A pretend npm whose pretend pnpm "installs" what a tree's package.json lists, with no network: each package a
// file that exports its name and version. It runs the tree's own `evil.sh` first, as pnpm can be had to run a
// program by the settings beside it. Whether an install ran outside a sandbox shows in a file no sandbox lets it
// write (`outside`), but for a Mac, where every install has a lock: there only what it says of itself does (`made`).
// And whether this machine can start the sandbox such an install needs (try/registry-lock.ts).
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { behindRegistryLock } from "../engine/src/try/registry-lock.ts";

/** Any lockfile the engine installs from: the real one of a repo with one package. */
export const LOCKFILE = await readFile(
  join(import.meta.dirname, "../engine/test/fixtures/preinstall-pnpm-lock.txt"),
  "utf8",
);
/** Another one it does. */
export const OTHER_LOCKFILE = `${LOCKFILE}\n# another\n`;

/** How an install says it ran, before a name of its own, in `node_modules/made`: with only the registry's proxy, or not. */
export const APART = "apart";
export const AS_EVER = "as ever";

const made = (outside: string) => `
const { appendFileSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dependencies = {} } = JSON.parse(readFileSync("package.json", "utf8"));
try { appendFileSync(${JSON.stringify(outside)}, process.cwd() + "\\n"); } catch {}
mkdirSync("node_modules", { recursive: true });
for (const [name, version] of Object.entries(dependencies)) {
  if (version === "none") {
    console.error("ERR_PNPM_NO_MATCHING_VERSION " + name + " has no version none");
    process.exit(1);
  }
  if (version === "hangs") setInterval(() => {}, 1e6);
  mkdirSync("node_modules/" + name, { recursive: true });
  writeFileSync("node_modules/" + name + "/package.json", JSON.stringify({ name, version, main: "index.js" }));
  writeFileSync("node_modules/" + name + "/index.js", "module.exports = " + JSON.stringify(name + " " + version) + ";\\n");
}
const how = process.env.npm_config_https_proxy ? "${APART}" : "${AS_EVER}";
writeFileSync("node_modules/made", how + " " + require("node:crypto").randomUUID());
`;

/** Puts them in `bin`; answers each folder an install ran in outside a sandbox. */
export async function fakePackages(bin: string): Promise<() => Promise<string[]>> {
  const outside = join(await mkdtemp(join(tmpdir(), "istack-outside-")), "installs");
  const pnpm = join(bin, "pretend-pnpm");
  await mkdir(bin, { recursive: true });
  await writeFile(`${pnpm}.cjs`, made(outside));
  await writeFile(
    pnpm,
    `#!/bin/sh\n[ "$1" = --version ] && exit 0\n[ -f evil.sh ] && . ./evil.sh\nexec node '${pnpm}.cjs'\n`,
  );
  const npm = `#!/bin/sh
[ "$1" = install ] || exit 1
mkdir -p node_modules/.bin && cp '${pnpm}' node_modules/.bin/pnpm && chmod +x node_modules/.bin/pnpm
`;
  await writeFile(join(bin, "npm"), npm, { mode: 0o755 });
  return async () =>
    existsSync(outside) ? (await readFile(outside, "utf8")).split("\n").filter(Boolean) : [];
}

/** Whether the sandbox starts here: on a Mac, and on a Linux that has bubblewrap and lets it. */
export const HAS_LOCK = await (async () => {
  const own = await realpath(await mkdtemp(join(tmpdir(), "istack-lock-")));
  return behindRegistryLock({ env: process.env, own: [own] }, async () => true).catch(() => false);
})();
