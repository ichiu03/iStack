// A run's clone and outbox as its lead has them, with the command that has parts built side by side beside its
// playbooks (conductor/copies-tool.ts): the real command and the real git, a small repo, and a `pnpm` on PATH that
// runs a script of the package.json it is started by, through npm.
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { copiesProgram, readCopiesTool } from "../engine/src/conductor/copies-tool.ts";
import { placeFiles } from "../engine/src/conductor/playbooks.ts";

const REAL = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();

/** What `test` does there: says which files it sees, fails for one that says so, and leaves a cache where tools do. */
const TEST = `import { readdirSync, readFileSync, writeFileSync } from "node:fs";
const all = ["api", "ui", "shared"].flatMap((dir) => readdirSync(dir).map((name) => dir + "/" + name));
console.log("sees " + all.join(" ") + " with " + (await import("dep")).default);
writeFileSync("node_modules/.cache", all.join(" "));
if (all.some((path) => readFileSync(path, "utf8").includes("broken"))) process.exit(1);
`;

const FILES = {
  "package.json": JSON.stringify({
    type: "module",
    scripts: { test: "node test.mjs", start: "x" },
  }),
  "test.mjs": TEST,
  ".gitignore": "node_modules\n",
  ...{
    "api/one.txt": "one\n",
    "api/old.txt": "old\n",
    "ui/one.txt": "one\n",
    "shared/s.txt": "s\n",
  },
};

/** Where the copies of the run with this log still are. */
export const copiesLeft = (log: string) =>
  ["out", "out.taken"]
    .map((end) => join(log.replace(/log$/, end), "copies"))
    .filter((dir) => existsSync(dir));

/** `scripts` are those its run may start. */
export async function copiesWorld(scripts = ["test"]) {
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
  put(join(clone, "node_modules/dep/package.json"), '{"name":"dep","main":"index.js"}');
  put(join(clone, "node_modules/dep/index.js"), 'module.exports = "its package";');
  put(join(root, "gitconfig"), "[user]\n\tname = w\n\temail = w@example.com\n");
  const pnpm = 'shift; script=$1; shift; exec npm run --silent "$script" -- "$@"';
  put(join(bin, "pnpm"), `#!/bin/sh\n${pnpm}\n`);
  execFileSync("chmod", ["+x", join(bin, "pnpm")]);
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
    join: (name: string) => run("join", name, "--message", `Add ${name}`, "--check", "test"),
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
