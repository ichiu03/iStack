// A pull request to try for real (e2e/try-it.spec.ts): a local repository standing in for GitHub that
// holds this folder's files with a change to the app, and an npm that installs this folder's packages
// instead of downloading them. The build, the sample data and the window are the pull request's own.
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { git } from "./review-fixtures.ts";

const REPO_DIR = resolve(import.meta.dirname, "..");

/** Text of the pull request's own version alone, on its board. */
export const CHANGED = "Waiting for you";

/** What the pull request changes: a heading, and a port its window can be read through. */
const CHANGES: [file: string, from: string, to: (port: number) => string][] = [
  ["app/src/window/core-view.ts", '"Needs your yes"', () => JSON.stringify(CHANGED)],
  [
    "app/src/main.ts",
    "const handle =",
    (port) => `app.commandLine.appendSwitch("remote-debugging-port", "${port}");\nconst handle =`,
  ],
];

/** Puts the pull request in a repository under `dir`; answers where that is, and its commit. */
export async function originToTry(dir: string, pr: number, port: number) {
  const url = join(dir, "to-try.git");
  const work = join(dir, "to-try");
  const files = git(REPO_DIR, "ls-files", "-co", "--exclude-standard").split("\n");
  for (const file of files) {
    await mkdir(dirname(join(work, file)), { recursive: true });
    await copyFile(join(REPO_DIR, file), join(work, file));
  }
  for (const [file, from, to] of CHANGES) {
    const text = await readFile(join(work, file), "utf8");
    if (!text.includes(from)) throw new Error(`${file} has no ${from} to change`);
    await writeFile(
      join(work, file),
      text.replace(from, () => to(port)),
    );
  }
  git(dir, "init", "--quiet", "--bare", url);
  git(work, "init", "--quiet", "-b", "main");
  git(work, "add", "--all");
  git(work, "commit", "--quiet", "-m", "a change to the app");
  git(work, "push", "--quiet", url, "main:refs/heads/main", `main:refs/pull/${pr}/head`);
  return { url, head: git(work, "rev-parse", "HEAD") };
}

/**
 * Puts it as `npm` in `bin`: iStack runs pnpm through npm, in a folder of its own, and names the copy
 * after the script that goes there. Installing links this folder's packages, and building runs the
 * compiler, as `pnpm run build` does. Not on a Mac: the lock lets a copy read nothing of this folder,
 * so there the real npm downloads them, as it does for the user.
 */
export async function npmToTry(bin: string): Promise<void> {
  const packages = JSON.stringify(join(REPO_DIR, "node_modules"));
  const script = `#!${process.execPath}
const { cpSync, mkdirSync, readdirSync, symlinkSync } = require("node:fs");
const { join } = require("node:path");
process.chdir(process.argv[process.argv.indexOf("-c") + 2]);
if (process.argv.at(-1) === "build") {
  const tsc = join(${packages}, "typescript/bin/tsc");
  const args = [tsc, "-p", "tsconfig.build.json"];
  process.exit(require("node:child_process").spawnSync(process.execPath, args, { stdio: "inherit" }).status);
}
mkdirSync("node_modules");
for (const name of readdirSync(${packages})) symlinkSync(join(${packages}, name), join("node_modules", name));
`;
  await writeFile(join(bin, "npm"), script, { mode: 0o755 });
}
