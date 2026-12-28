// A run's clone and outbox as its lead has them, with the command that has parts built side by side beside its
// playbooks (conductor/copies-tool.ts): the real command and the real git, a small repo, and a `pnpm` on PATH that
// runs a script of the package.json it is started by, through npm.
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copiesProgram, readCopiesTool } from "../engine/src/conductor/copies-tool.ts";
import { placeFiles } from "../engine/src/conductor/playbooks.ts";

const REAL = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

/**
 * What `test` does there: says which files it sees, fails for one that says it is broken or that it needs a file that
 * isn't there, and leaves a cache where tools do.
 */
const TEST = `import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
const all = ["api", "ui", "shared"].flatMap((dir) => readdirSync(dir).map((name) => dir + "/" + name));
console.log("sees " + all.join(" ") + " with " + (await import("dep")).default);
writeFileSync("node_modules/.cache", all.join(" "));
const text = all.filter((path) => path.endsWith(".txt")).map((path) => readFileSync(path, "utf8")).join("");
const needs = [...text.matchAll(/needs (\\S+)/g)].map(([, path]) => path);
if (text.includes("broken") || !needs.every((path) => existsSync(path))) process.exit(1);
`;

const FILES = {
  "package.json": JSON.stringify({
    type: "module",
    scripts: { test: "node test.mjs", tool: "reads", start: "x" },
  }),
  "test.mjs": TEST,
  ".gitignore": "node_modules\nbuild\n",
  ...{ "api/one.txt": "one\n", "api/old.txt": "old\n" },
  ...{ "ui/one.txt": "one\n", "ui/two.txt": "two\n", "shared/s.txt": "s\n" },
};

/** Packages as pnpm 10 makes them in `clone`: a program there looks for others by the clone's own path. */
const packagesOf = (clone: string) => ({
  "dep/package.json": '{"name":"dep","main":"index.js"}',
  "dep/index.js": 'module.exports = "its package";',
  "reads.cjs":
    'console.log(require("node:fs").readFileSync(require.resolve("lib/one.txt"), "utf8"));',
  ".bin/reads": `#!/bin/sh
export NODE_PATH="${clone}/node_modules/.pnpm/node_modules"
exec node "$(dirname "$0")/../reads.cjs"
`,
});

/** Such a pnpm: it looks whether what is there was installed there, unless it is told not to. */
const PNPM = `#!/bin/sh
[ "$1" = --config.verify-deps-before-run=false ] || { echo ERR_PNPM_VERIFY_DEPS_BEFORE_RUN; exit 1; }
shift 2; script=$1; shift; exec npm run --silent "$script" -- "$@"
`;

/** Where the copies of the run with this log still are. */
export const copiesLeft = (log: string) =>
  ["out", "out.taken"]
    .map((end) => join(log.replace(/log$/, end), "copies"))
    .filter((dir) => existsSync(dir));

/** `scripts` are those its run may start. */
export async function copiesWorld(scripts = ["test", "tool"]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "istack copies-")));
  const [clone, bin, log] = [
    join(root, "clone"),
    join(root, "bin"),
    join(root, "runs/issue-7-1.log"),
  ];
  const playbooks = log.replace(/log$/, "playbooks");
  const outbox = log.replace(/log$/, "out");
  const copies = join(outbox, "copies");
  const put = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const git = (...args: string[]) =>
    execFileSync(REAL, ["-C", clone, ...args], { encoding: "utf8" }).trim();
  for (const dir of [clone, outbox]) mkdirSync(dir, { recursive: true });
  for (const [path, text] of Object.entries(FILES)) put(join(clone, path), text);
  for (const [path, text] of Object.entries(packagesOf(clone)))
    put(join(clone, "node_modules", path), text);
  mkdirSync(join(clone, "node_modules/.pnpm/node_modules"), { recursive: true });
  symlinkSync("../../../api", join(clone, "node_modules/.pnpm/node_modules/lib"));
  put(join(root, "gitconfig"), "[user]\n\tname = w\n\temail = w@example.com\n");
  put(join(bin, "pnpm"), PNPM);
  for (const program of [join(bin, "pnpm"), join(clone, "node_modules/.bin/reads")])
    chmodSync(program, 0o755);
  const env = {
    ...process.env,
    ...{ PATH: `${bin}:${process.env.PATH}`, GIT_CONFIG_GLOBAL: join(root, "gitconfig") },
  };
  const commit = (subject: string) => {
    git("add", ".");
    execFileSync(REAL, ["-C", clone, "commit", "-qm", subject], { env });
  };
  execFileSync(REAL, ["init", "-q", "-b", "main", clone]);
  commit("start");
  await placeFiles(playbooks, await readCopiesTool({ dir: clone, log }, scripts));

  const words = (args: string[]) => [copiesProgram(playbooks), ...args];
  /** The command, run to its end. */
  const run = (...args: string[]) => {
    const how = { cwd: clone, env, encoding: "utf8", timeout: 60_000 } as const;
    const { status, stdout, stderr } = spawnSync(process.execPath, words(args), how);
    return { ok: status === 0, said: `${stdout}${stderr}` };
  };
  return {
    ...{ root, clone, git, commit, put, run },
    copy: (name: string, path = "") => join(copies, name, path),
    /** Has the lead join it, with the repo's own test as its check. */
    join: (name: string, check = "test") =>
      run("join", name, "--message", `Add ${name}`, "--check", check),
    /** The same, still going. */
    joining: (name: string): ChildProcess =>
      spawn(
        process.execPath,
        words(["join", name, "--message", `Add ${name}`, "--check", "test"]),
        {
          ...{ cwd: clone, env, stdio: ["ignore", "pipe", "pipe"] },
        },
      ),
    read: (path: string) => readFileSync(join(clone, path), "utf8"),
    /** The lead's branch, the newest first, and what its folder holds beyond that. */
    line: () => git("log", "--format=%s").split("\n"),
    loose: () => git("status", "--porcelain"),
    left: () => (existsSync(copies) ? readdirSync(copies).sort() : []),
    /** From now on git does this first, whenever it is called for `what`; `$git` is the real one. */
    whenGit(what: string, does: string) {
      const script = `#!/bin/sh\ngit='${REAL}'\ncase " $* " in *" ${what} "*)\n${does}\n;; esac\nexec "$git" "$@"\n`;
      writeFileSync(join(bin, "git"), script, { mode: 0o755 });
    },
    plainGit: () => rmSync(join(bin, "git"), { force: true }),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
