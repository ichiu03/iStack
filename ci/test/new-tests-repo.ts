// Makes a small repo with a PR in it, for the new-tests check's own tests.
import { execFileSync } from "node:child_process";
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { checkNewTests } from "../new-tests/check.ts";

const ROOT = resolve(import.meta.dirname, "../..");
export const VITEST = 'import { expect, it } from "vitest";\n';

const CONFIG = {
  "package.json": '{ "type": "module" }',
  "vitest.config.ts":
    'export default { test: { include: ["test/**/*.{test,spec}.{ts,mts,js}"] } };\n',
  "playwright.config.ts": 'export default { testDir: "e2e" };\n',
  "tsconfig.build.json": JSON.stringify({
    compilerOptions: {
      ...{ rootDir: ".", outDir: "dist", module: "nodenext", target: "es2024" },
      ...{ types: [], strict: true },
    },
    include: ["src"],
  }),
};

export type Files = Record<string, string>;

/** A repo with a commit of `before` and one of `after` on top, and what the check says of it.
 * `onBase` is what the base branch gained since. */
export async function judged(
  before: Files,
  after: Files,
  unchanged: string | null = null,
  onBase: Files | null = null,
  ended?: AbortSignal,
) {
  const repo = await tempDir();
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo });
  const commit = async (files: Files) => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(repo, path)), { recursive: true });
      await writeFile(join(repo, path), text);
    }
    git("add", "-A", "--", ...Object.keys(files));
    git("commit", "-q", "-m", "files");
  };
  git("init", "-q");
  await symlink(join(ROOT, "node_modules"), join(repo, "node_modules"));
  await commit({ ...CONFIG, ...before });
  git("tag", "left");
  await commit(after);
  git("tag", "pr");
  if (onBase) git("checkout", "-q", "left");
  if (onBase) await commit(onBase);
  // Reached through a symlink, as a Mac's temp folder is.
  const scratch = await tempDir();
  const link = join(await tempDir(), "link");
  await symlink(scratch, link);
  const { result, text } = await checkNewTests({
    repo,
    scratch: link,
    base: onBase ? "HEAD" : "left",
    head: "pr",
    unchanged,
    ms: 10 * 60_000,
    ended,
  });
  /** The finding over a test's name, less its file: "FAILED: Passes on the old code..." */
  const said = (test: string) => {
    const lines = text.split("\n");
    const at = lines.indexOf(`    ${JSON.stringify(test)}`);
    const finding = lines.slice(0, Math.max(at, 0)).findLast((line) => !line.startsWith(" "));
    return finding?.replace(/: "[^"]+":/, ":") ?? null;
  };
  return { result, text, said, left: await readdir(scratch) };
}

export type Judged = Awaited<ReturnType<typeof judged>>;
