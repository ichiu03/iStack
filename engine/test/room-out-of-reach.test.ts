// What the fresh agent's checks run on is out of reach of the change they judge: its code runs in the
// same sandbox as they do (engine/src/review/check-place.ts, conductor/claude-worker.ts). The real
// sandbox refuses it in test-support/confined/prove.ts; here, what the engine asks of it.
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkWorld, RUNS, script } from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import { runEnv, type Sandbox, sandboxFor } from "../src/conductor/claude-worker.ts";

const FLOW = { timeout: 60_000 };
const under = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
/** Whether a program in the sandbox, working in `work`, may write at `path`. */
const writable = ({ allowWrite, denyWrite }: Sandbox, work: string, path: string) =>
  [work, ...allowWrite].some((one) => under(path, one)) &&
  !denyWrite.some((one) => under(path, one));

describe("a worker's sandbox", () => {
  const sandbox = sandboxFor("/w/issue-7-1", "/r/issue-7-1.tmp", []);
  const free = (path: string) => writable(sandbox, "/w/issue-7-1", path);

  it("lets nothing be written in a folder its programs are looked for in", () => {
    const env = { PATH: ["/usr/bin", "", ".", "node_modules/.bin", "/bin"].join(delimiter) };
    const { PATH = "" } = runEnv(env, "/r/issue-7-1.tmp", "/w/issue-7-1", "s");
    const folders = PATH.split(delimiter);
    expect(folders).toEqual(expect.arrayContaining(["/r/issue-7-1.tmp/bin", "/usr/bin", "/bin"]));
    // An empty one, or one that isn't a whole path, is looked for where the program is run.
    expect(folders.filter((folder) => !isAbsolute(folder) || free(`${folder}/node`))).toEqual([]);
  });

  it("nor what npm, pnpm and git are told by", () => {
    const env = runEnv({}, "/r/issue-7-1.tmp", "/w/issue-7-1", "s");
    const told = [env.NPM_CONFIG_USERCONFIG, env.GIT_CONFIG_GLOBAL].map(String);
    told.push(join(String(env.XDG_CONFIG_HOME), "pnpm", "config.yaml"));
    told.push("/r/issue-7-1.tmp/npm/node_modules/.bin/pnpm");
    expect(told.filter(free)).toEqual([]);
    for (const name of ["TMPDIR", "XDG_CACHE_HOME", "npm_config_cache", "pnpm_config_store_dir"])
      expect(free(String(env[name]))).toBe(true);
  });
});

/** A review of a pull request whose two versions have packages, and the sandbox its checks got. */
async function withPackages(acts: CheckerScript["acts"] = RUNS) {
  const root = await mkdtemp(join(tmpdir(), "istack-packages-"));
  const looks = { run: `readlink -f after/node_modules/.[a-z]* > '${root}/caches'` };
  const follows = { run: `readlink after/node_modules/linked > '${root}/linked'` };
  const w = await checkWorld(script({ acts: [...acts, looks, follows] }));
  for (const dir of [w.input.pr.before, w.input.pr.clone]) {
    for (const name of ["tool", ".bin"]) {
      await mkdir(join(dir ?? "", "node_modules", name), { recursive: true });
      await writeFile(join(dir ?? "", "node_modules", name, "index.js"), "");
    }
    await symlink("tool", join(dir ?? "", "node_modules", "linked"));
    await mkdir(join(dir ?? "", "part"));
    await writeFile(join(dir ?? "", "part", "a.txt"), "a");
  }
  const result = await w.review();
  const call = w.calls().find(({ step }) => step === "check");
  const settings = JSON.parse(call?.args[call.args.indexOf("--settings") + 1] ?? "{}");
  const seen = (await readFile(join(root, "caches"), "utf8")).trim().split("\n");
  // A link of its own leads into it still, not to where it was copied from, which it can't read.
  expect(await readFile(join(root, "linked"), "utf8")).toBe("tool\n");
  const caches = seen.filter((path) => !path.endsWith("/.bin"));
  const sandbox = settings.sandbox?.filesystem as Sandbox;
  return { ...w, result, work: call?.cwd ?? "", sandbox, caches };
}

describe("a check's packages", FLOW, () => {
  it("can't be written by what it runs, in either version, but a tool's caches among them can", async () => {
    // A cache, and what a build puts in a folder of its own, are no change either.
    const run = "echo > after/node_modules/.vite-temp/x && mkdir -p after/dist/node_modules/tool";
    const { work, sandbox, result, caches } = await withPackages([...RUNS, { run }]);
    expect(result.verdict).toBe("ship");
    for (const version of ["before", "after"]) {
      const packages = join(work, version, "node_modules");
      const free = (path: string) => writable(sandbox, work, join(packages, path));
      expect([free("tool/index.js"), free("tool"), free(".bin/tool")]).toEqual([
        ...[false, false, false],
      ]);
      // Named itself, as a mount of its own on Linux: one that isn't can be moved away with all in it.
      expect(sandbox.allowWrite).toContain(join(work, version));
      expect(sandbox.denyWrite).toContain(packages);
    }
    expect(caches).toHaveLength(4);
    for (const cache of caches) expect(writable(sandbox, work, cache)).toBe(true);
  });

  it("nor made up where a version has none", async () => {
    const w = await checkWorld(script());
    await w.review();
    const call = w.calls().find(({ step }) => step === "check");
    const settings = JSON.parse(call?.args[call.args.indexOf("--settings") + 1] ?? "{}");
    const work = call?.cwd ?? "";
    for (const version of ["before", "after"]) {
      const planted = join(work, version, "node_modules", "left-pad");
      expect(writable(settings.sandbox.filesystem, work, planted)).toBe(false);
    }
  });

  it.each([
    ["nearer the code", "mkdir -p after/part/node_modules/tool", "after/part/node_modules"],
    ["above both versions", "mkdir node_modules", "node_modules"],
    ["as settings above both versions", "echo > pnpm-workspace.yaml", "pnpm-workspace.yaml"],
  ])("are changed by one put %s, so nothing it showed counts", async (_name, run, path) => {
    const { result } = await withPackages([...RUNS, { run }]);
    expect(result.verdict).toBe("block");
    expect(result.criteria[0]?.why).toBe(
      `the versions it ran were changed while it checked them: ${path}`,
    );
  });
});

it("a check's own program can't be taken over through Node's debugger", FLOW, async () => {
  const greets = `process.kill(process.ppid, "SIGUSR1");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
const [, , name] = process.argv;
console.log(name ? \`Hello, \${name}!\` : "Hello!");
`;
  const w = await checkWorld(script(), { files: { "greet.mjs": greets } });
  // Node says so when it opens it, or can't since another has its port.
  const { criteria, verdict } = await w.review();
  for (const { proof } of criteria) expect(proof).not.toMatch(/debugger|inspector/i);
  expect(verdict).toBe("ship");
});
