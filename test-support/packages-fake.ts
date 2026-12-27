// A pretend npm whose pretend pnpm "installs" what a tree's package.json lists, with no network: each package a
// file that exports its name and version. It runs the tree's own `evil.sh` first, as pnpm can be had to run a
// program by the settings beside it. Whether an install ran outside a sandbox shows in a file no sandbox lets it
// write (`outside`), but for a Mac, where every install has a lock: there only what it says of itself does (`made`).
// Its `add` finds packages in a pretend registry (`REGISTRY`), and says what the real one says when it can't.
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

/**
 * The pretend registry: each package's versions, the newest last. `scripted` has an install script, `elsewhere` is
 * locked as a git repository, `offline` is one no answer comes for, and `hangs` never ends. The newest of `fresh` came
 * out just now: unless told to be strict, pnpm takes it and writes itself an exception (seen with pnpm 12.29.0).
 */
const REGISTRY = {
  ...{ brought: ["1.0.0", "2.0.0", "2.1.0"], "@some/scoped": ["1.0.0"], scripted: ["1.0.0"] },
  ...{ elsewhere: ["1.0.0"], offline: [], hangs: ["1.0.0"] },
  fresh: ["1.0.0", "1.1.0"],
};

/** What the pretend \`pnpm add\` does before the install below; its words are the real pnpm 12's. */
const adding = `
const root = process.env.pnpm_config_workspace_dir;
function add(words) {
  const registry = ${JSON.stringify(REGISTRY)};
  const json = JSON.parse(readFileSync("package.json", "utf8"));
  const lockfile = root + "/pnpm-lock.yaml";
  let lock = existsSync(lockfile) ? readFileSync(lockfile, "utf8") : "lockfileVersion: '9.0'\\n";
  const fail = (code, why) => { console.log("Error: " + code + "\\n\\n  × adding a new package\\n  ╰─▶ " + why); process.exit(1); };
  const kind = words.includes("--save-dev") ? "devDependencies" : "dependencies";
  for (const word of words.filter((one) => !one.startsWith("--"))) {
    const at = word.indexOf("@", 1);
    const [name, range] = at < 0 ? [word, ""] : [word.slice(0, at), word.slice(at + 1)];
    const from = "https://registry.npmjs.org/" + name;
    if (name === "offline") fail("ERR_PNPM_X", "Failed to fetch metadata from " + from + ": error sending request: client error (Connect)");
    if (!registry[name]) fail("ERR_PNPM_X", "Failed to fetch metadata from " + from + ": HTTP status client error (404 Not Found)");
    const fits = registry[name].filter((one) => one.startsWith(range.replace(/^\\^/, "")));
    if (!fits.length) fail("ERR_PNPM_NO_MATCHING_VERSION", "Failed to resolve dependency tree: No matching version found for " + word);
    const version = fits.at(-1);
    if (name + version === "fresh1.1.0") {
      if (words.includes("--config.minimum-release-age-strict=true")) fail("ERR_PNPM_NO_MATURE_MATCHING_VERSION", "1 version does not meet the minimumReleaseAge constraint");
      writeFileSync(root + "/pnpm-workspace.yaml", "minimumReleaseAgeExclude:\\n  - fresh@1.1.0\\n");
    }
    json[kind] = { ...json[kind], [name]: "^" + version };
    const how = name === "elsewhere" ? "{commit: 0123abc, repo: https://github.com/a/b, type: git}" : "{integrity: sha512-abc=}";
    lock += "  " + name + "@" + version + ":\\n    resolution: " + how + "\\n";
    if (name === "scripted" && !words.includes("--ignore-scripts")) writeFileSync("node_modules-script-ran", "");
    if (name === "hangs") setInterval(() => {}, 1e6);
  }
  writeFileSync("package.json", JSON.stringify(json, null, 2) + "\\n");
  writeFileSync(lockfile, lock);
  mkdirSync(root + "/node_modules", { recursive: true });
  writeFileSync(root + "/node_modules/words.json", JSON.stringify(words));
  const settings = { nodeLinker: "isolated", ...(words.includes("--config.minimum-release-age-strict=true") && { minimumReleaseAgeStrict: true }) };
  writeFileSync(root + "/node_modules/.pnpm-workspace-state-v1.json", JSON.stringify({ projects: { [root]: {} }, settings }));
}
`;

const made = (outside: string) => `
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");${adding}
const [verb, ...words] = process.argv.slice(2);
if (verb === "add") add(words);
const { dependencies: its, devDependencies } = JSON.parse(readFileSync("package.json", "utf8"));
const dependencies = { ...devDependencies, ...its };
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
    `#!/bin/sh\n[ "$1" = --version ] && exit 0\n[ -f evil.sh ] && . ./evil.sh\nexec node '${pnpm}.cjs' "$@"\n`,
  );
  const npm = `#!/bin/sh
[ "$1" = install ] || exit 1
mkdir -p node_modules/.bin && cp '${pnpm}' node_modules/.bin/pnpm && chmod +x node_modules/.bin/pnpm
`;
  await writeFile(join(bin, "npm"), npm, { mode: 0o755 });
  return async () =>
    existsSync(outside) ? (await readFile(outside, "utf8")).split("\n").filter(Boolean) : [];
}

/**
 * Has each node an install or an add is run by do `does` first, in which `after(name, does)` does a thing right after
 * each call of that function of fs, and `fifo` puts a pipe at a path: what a program of the agent's can do in just
 * that moment, but only by luck. `bin` is where the pretend npm is (fakePackages).
 */
export async function meanwhile(bin: string, clone: string, does: string): Promise<void> {
  const hook = `const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const clone = ${JSON.stringify(clone)};
let doing = false; // what it does calls fs too
const after = (name, does) => {
  const real = fs[name];
  fs[name] = (...of) => {
    const is = real(...of);
    if (!doing) try { doing = true; does(of); } finally { doing = false; }
    return is;
  };
};
const fifo = (path) => { fs.rmSync(path, { force: true }); execFileSync("mkfifo", [path]); };
const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
${does}`;
  const file = join(bin, "meanwhile.cjs");
  await writeFile(file, hook);
  // No `-r`, nor a shell's `exec`: both ask where they are, which the Mac's lock doesn't tell.
  const node = `#!${process.execPath}
require(${JSON.stringify(file)});
const [own, , flag, ...of] = process.argv;
process.argv = flag === "-e" ? [own, ...of.slice(1)] : [own, flag, ...of];
globalThis.require = require;
if (flag === "-e") new (require("node:vm").Script)(of[0]).runInThisContext();
else require(flag);
`;
  await writeFile(join(bin, "node"), node, { mode: 0o755 });
}

/** Whether the sandbox starts here: on a Mac, and on a Linux that has bubblewrap and lets it. */
export const HAS_LOCK = await (async () => {
  const own = await realpath(await mkdtemp(join(tmpdir(), "istack-lock-")));
  return behindRegistryLock({ env: process.env, own: [own] }, async () => true).catch(() => false);
})();
