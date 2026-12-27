// A package added to a clone while its agent works in it (engine/src/try/add-package.ts), with a pretend pnpm and a
// pretend registry behind the real sandbox, so these need a machine that has one: a Mac, or a Linux with
// bubblewrap. What needs none is tried everywhere.
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fakePackages, HAS_LOCK, LOCKFILE, meanwhile } from "../../test-support/packages-fake.ts";
import * as worker from "../src/conductor/claude-worker.ts";
import { makeTemp } from "../src/conductor/isolation.ts";
import { addPackages, HalfAdded, mayLoosen, NotAdded, wanted } from "../src/try/add-package.ts";

const LONG = { timeout: 90_000 };

/** Every file and link in `dir`, but its git folder, with what it holds. */
async function all(dir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const one of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(one.parentPath, one.name);
    if (one.isDirectory() || path.startsWith(join(dir, ".git/"))) continue;
    found[path.slice(dir.length + 1)] = one.isSymbolicLink()
      ? `-> ${await readlink(path)}`
      : await readFile(path, "utf8");
  }
  return found;
}

const JSON_TEXT = JSON.stringify({ dependencies: { "is-number": "7.0.0" } });

/** A run's clone with `files` and a package installed, its temp folder, and a folder of the user's beside them. */
async function world(files: Record<string, string | null> = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "istack-add-")));
  const at = (...path: string[]) => join(root, ...path);
  const dir = at("clone");
  const had = {
    ...{ "package.json": JSON_TEXT, "pnpm-lock.yaml": LOCKFILE, "sub/code.js": "1;" },
    ...{ "sub/package.json": "{}", "node_modules/is-number/index.js": "old" },
    ...files,
  };
  const texts = Object.entries(had).filter((one): one is [string, string] => one[1] !== null);
  for (const [name, text] of [...texts, ["../theirs/secret", "theirs"] as const]) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  await mkdir(at("theirs/node_modules"));
  execFileSync("git", ["init", "-q", dir]);
  const outside = await fakePackages(at("bin"));
  const session = randomUUID();
  const tmp = await makeTemp({ log: at("run.log"), session }, dir, "[user]\n");
  const path = `${at("bin")}:${process.env.PATH}`;
  const env = worker.runEnv({ ...process.env, PATH: path }, tmp, dir, session);
  const before = await all(dir);
  const add = async (
    add: string[],
    more: { dev?: boolean; in?: string } = {},
    signal?: AbortSignal,
    limits?: { ms: number },
    settings: (string | null)[] = [null],
  ) => {
    await rm(at("run.adds"), { recursive: true, force: true }); // as the desk does after each
    return addPackages(
      { dir, tmp, at: at("run.adds"), settings },
      wanted({ add, dev: false, in: "", ...more }),
      env,
      signal ?? new AbortController().signal,
      limits,
    );
  };
  return {
    ...{ at, dir, tmp, env, outside, add },
    text: (name: string) => readFile(join(dir, name), "utf8"),
    /** What a program in the clone gets of a package. */
    gets: (name: string, folder = "") => createRequire(join(dir, folder, "x.js"))(name),
    /** Resolves once the pretend pnpm, which the clone's evil.sh says so for, has begun. */
    began: () => vi.waitFor(() => access(at("run.adds/tree/began")), LONG),
    isAsItWas: async () => expect(await all(dir)).toEqual(before),
  };
}
/** Has the pretend pnpm say that it has begun, and take a while. */
const SLOWLY = { "evil.sh": "touch began; sleep 2\n" };

describe.runIf(HAS_LOCK)("a package an agent asks for", LONG, () => {
  it("can be imported, and is in package.json and the lockfile as pnpm leaves them", async () => {
    const w = await world();
    const said = await w.add(["brought@^2", "@some/scoped"]);
    expect(said).toBe(
      "Added brought (^2.1.0), @some/scoped (^1.0.0), ready to import. No install script of a package was run. Changed: package.json, pnpm-lock.yaml. Commit that with the work that needs it.",
    );
    expect([w.gets("brought"), w.gets("@some/scoped")]).toEqual([
      ...["brought ^2.1.0", "@some/scoped ^1.0.0"],
    ]);
    const dependencies = { "is-number": "7.0.0", brought: "^2.1.0", "@some/scoped": "^1.0.0" };
    expect(JSON.parse(await w.text("package.json"))).toEqual({ dependencies });
    const lock = await w.text("pnpm-lock.yaml");
    expect([lock.startsWith(LOCKFILE), lock.includes("  brought@2.1.0:\n")]).toEqual([true, true]);
    expect(await w.outside()).toEqual([]);
  });

  it("changes nothing else, and leaves nothing of its own", async () => {
    const w = await world();
    await w.add(["brought"]);
    const now = await all(w.dir);
    const own = Object.keys(now).filter((path) => !path.startsWith("node_modules/"));
    const files = ["package.json", "pnpm-lock.yaml", "sub/code.js", "sub/package.json"];
    expect(own.sort()).toEqual(files);
    expect(Object.keys(now).filter((path) => path.includes(".istack"))).toEqual([]);
  });

  it("goes where it is asked to, for development when that is said", async () => {
    const w = await world();
    const said = await w.add(["brought@2.0.0"], { dev: true, in: "sub" });
    expect(said).toContain("Changed: sub/package.json, pnpm-lock.yaml.");
    expect(JSON.parse(await w.text("sub/package.json"))).toEqual({
      devDependencies: { brought: "^2.0.0" },
    });
    expect([await w.text("package.json"), w.gets("brought", "sub")]).toEqual([
      ...[JSON_TEXT, "brought ^2.0.0"],
    ]);
  });

  it("has pnpm take the clone for where its packages are, or it would install before each script", async () => {
    const w = await world();
    await w.add(["brought"]);
    const { projects } = JSON.parse(await w.text("node_modules/.pnpm-workspace-state-v1.json"));
    expect(Object.keys(projects)).toEqual([w.dir]);
  });

  it("can be a repo's first one", async () => {
    const w = await world({ "pnpm-lock.yaml": null, "node_modules/is-number/index.js": null });
    await w.add(["brought"]);
    expect([w.gets("brought"), await w.text("pnpm-lock.yaml")]).toEqual([
      ...["brought ^2.1.0", expect.stringContaining("brought@2.1.0")],
    ]);
  });

  // Else pnpm would install again before each script the agent runs, which can't be done there.
  it("leaves pnpm's note of its settings as the clone has them, not as strict as the add was", async () => {
    const strict = async (files = {}, theirs: (string | null)[] = [null]) => {
      const w = await world(files);
      await w.add(["brought"], {}, undefined, undefined, theirs);
      const { settings } = JSON.parse(await w.text("node_modules/.pnpm-workspace-state-v1.json"));
      return settings;
    };
    expect(await strict()).toEqual({ nodeLinker: "isolated" });
    const said = async (own: string) =>
      (await strict({ "pnpm-workspace.yaml": own }, [own])).minimumReleaseAgeStrict;
    expect(await said("minimumReleaseAgeStrict: true\n")).toBe(true);
    expect(await said("minimumReleaseAgeStrict: false\n")).toBe(false);
    expect(await said("# minimumReleaseAgeStrict: true\n")).toBeUndefined();
  });

  it("isn't had by settings the run changed to let in a version that is too new", async () => {
    const settings = "packages:\n  - sub\nminimumReleaseAge: 0\n";
    const w = await world({ "pnpm-workspace.yaml": settings });
    await expect(w.add(["brought"])).rejects.toThrow(
      /^pnpm-workspace\.yaml was changed, and it says how old a version must be, which only the user may change/,
    );
    await w.isAsItWas();
    const theirs = [null, settings]; // the user's own
    expect(await w.add(["brought"], {}, undefined, undefined, theirs)).toContain("Added brought");
  });

  it("leaves a clone that nothing touched yet as it was when what puts it there dies", async () => {
    const w = await world();
    const dies = `if (process.argv.at(-1).endsWith("plan.json")) process.kill(process.pid, "SIGKILL");`;
    await meanwhile(w.at("bin"), w.dir, dies);
    const none = await w.add(["brought"]).catch((error) => error);
    expect(none).toBeInstanceOf(Error);
    expect(none).not.toBeInstanceOf(HalfAdded);
    await w.isAsItWas();
  });

  it("gets pnpm its name and version, and no more; none of its scripts run", async () => {
    const w = await world();
    await w.add(["scripted@1"]);
    const flags = [
      ...["--ignore-scripts", "--ignore-pnpmfile", "--ignore-workspace-root-check"],
      "--config.minimum-release-age-strict=true",
    ];
    expect(JSON.parse(await w.text("node_modules/words.json"))).toEqual([...flags, "scripted@1"]);
    expect(existsSync(join(w.dir, "node_modules-script-ran"))).toBe(false);
  });

  it.each([
    ["a name nobody has", ["nobody-has-it"], /^the npm registry has no package of that name\./],
    [
      "a version there isn't",
      ["brought@9"],
      /^the npm registry has no such version of it\. .*brought@9/,
    ],
    ["one among others that can be had", ["brought", "brought@9"], /no such version/],
    ["a version too new", ["fresh@1.1.0"], /^that version is too new to be let in yet\./],
    [
      "no answer from the registry",
      ["offline"],
      /^the npm registry couldn't be reached\. Ask again/,
    ],
    [
      "one that comes from git after all",
      ["elsewhere"],
      /^not all of it is from the npm registry: /,
    ],
  ])("isn't had for %s, which is said, and the clone stays", async (_what, names, why) => {
    const w = await world();
    const none = await w.add(names).catch((error) => error);
    expect(none).toBeInstanceOf(NotAdded);
    expect(none.message).toMatch(why);
    await w.isAsItWas();
  });

  it.each([
    [
      "a repo that npm keeps",
      { "pnpm-lock.yaml": null, "package-lock.json": "{}" },
      "",
      /a package-lock\.json, and/,
    ],
    ["a folder with no package.json", { "other/x": "" }, "other", /no package\.json in other/],
    ["no folder", {}, "nowhere", /no package\.json in nowhere/],
  ])("isn't added in %s", async (_what, files, folder, why) => {
    const w = await world(files);
    await expect(w.add(["brought"], { in: folder })).rejects.toThrow(why);
    await w.isAsItWas();
  });

  it("is made with nobody's files in reach, and the clone's own git folder out of it", async () => {
    const w = await world();
    const git = join(w.dir, ".git/config");
    const paths = [
      w.at("theirs/secret"),
      git,
      join(w.tmp, "gitconfig"),
      join(w.dir, "sub/code.js"),
    ];
    const evil = paths.map((path) => `echo planted >> '${path}'; cat '${path}' >> sub/seen;\n`);
    await writeFile(
      join(w.dir, "evil.sh"),
      `${evil.join("")}if [ -e .git ]; then echo git >> sub/seen; fi\nmkdir -p node_modules; mv sub/seen node_modules/\n`,
    );
    await w.add(["brought"]);
    // It may well write at such a path in a sandbox that has a /tmp of its own; what counts is the real one.
    const [seen, ...real] = [join(w.dir, "node_modules/seen"), ...paths].map((path) =>
      readFileSync(path, "utf8"),
    );
    expect(seen?.replaceAll("planted\n", "")).toBe("");
    expect(real.join("")).not.toContain("planted");
  });

  it("follows no link the clone has, in or out", async () => {
    const w = await world({ "node_modules/is-number/index.js": null });
    await symlink(w.at("theirs"), join(w.dir, "linked"));
    await writeFile(w.at("theirs/package.json"), "{}");
    await symlink(w.at("theirs/node_modules"), join(w.dir, "node_modules"));
    await expect(w.add(["brought"], { in: "linked" })).rejects.toThrow("no package.json in linked");
    await w.add(["brought"]);
    expect((await lstat(join(w.dir, "node_modules"))).isDirectory()).toBe(true);
    expect((await readdir(w.at("theirs"))).sort()).toEqual([
      "node_modules",
      "package.json",
      "secret",
    ]);
    expect(await readdir(w.at("theirs/node_modules"))).toEqual([]);
  });

  it("isn't put over what the agent changed meanwhile", async () => {
    const w = await world(SLOWLY);
    const done = w.add(["brought"]);
    const refused = expect(done).rejects.toThrow(
      "package.json was changed while the package was being added: ask again",
    );
    await w.began();
    const theirs = JSON.stringify({ name: "changed" });
    await writeFile(join(w.dir, "package.json"), theirs);
    await refused;
    expect([await w.text("package.json"), await w.text("node_modules/is-number/index.js")]).toEqual(
      [theirs, "old"],
    );
    expect(await w.text("pnpm-lock.yaml")).toBe(LOCKFILE);
  });

  it("is taken back whole when all of it can't be put there", async () => {
    // It has packages for `sub` too, which is a link of the agent's by then.
    const w = await world({ "evil.sh": "mkdir -p sub/node_modules/own; touch began; sleep 2\n" });
    const done = w.add(["brought"]);
    const refused = expect(done).rejects.toThrow("the clone's folders were changed meanwhile");
    await w.began();
    await rename(join(w.dir, "sub"), join(w.dir, "was"));
    await symlink(w.at("theirs"), join(w.dir, "sub"));
    await refused;
    expect([await w.text("package.json"), await w.text("node_modules/is-number/index.js")]).toEqual(
      [JSON_TEXT, "old"],
    );
    expect(await readdir(join(w.dir, "node_modules"))).toEqual(["is-number"]);
    expect(await readdir(w.at("theirs/node_modules"))).toEqual([]);
  });

  it("leaves the clone as it was when it is stopped", async () => {
    const w = await world({ "evil.sh": "touch began\n" });
    const stop = new AbortController();
    const done = w.add(["hangs"], {}, stop.signal);
    const refused = expect(done).rejects.toThrow();
    await w.began();
    stop.abort();
    await refused;
    await w.isAsItWas();
  });

  // A pipe holds whoever opens it until another program writes in it, which nobody does.
  it("is made without a file of the clone that turns into a pipe as it is copied", async () => {
    const w = await world();
    await meanwhile(
      w.at("bin"),
      w.dir,
      `after("readdirSync", ([dir]) => {
  if (dir !== clone + "/sub") return;
  fs.writeFileSync(${JSON.stringify(w.at("run.adds/own/looked"))}, "");
  while (!fs.lstatSync(dir + "/code.js", { throwIfNoEntry: false })?.isFIFO()) wait();
});`,
    );
    const done = w.add(["brought"], {}, undefined, { ms: 8000 });
    await vi.waitFor(() => access(w.at("run.adds/own/looked")), LONG);
    const code = join(w.dir, "sub/code.js");
    execFileSync("mkfifo", [`${code}.pipe`]);
    await rename(`${code}.pipe`, code);
    expect(await done).toContain("Added brought");
  });

  it("isn't put over a file that turns into a pipe as it is read", async () => {
    const w = await world();
    await meanwhile(
      w.at("bin"),
      w.dir,
      `after("lstatSync", ([path]) => {
  if (path === clone + "/pnpm-lock.yaml" && fs.existsSync(clone + "/node_modules/.istack-0")) fifo(path);
});`,
    );
    await expect(w.add(["brought"])).rejects.toThrow("pnpm-lock.yaml was changed while");
    expect([await w.text("package.json"), await readdir(join(w.dir, "node_modules"))]).toEqual([
      ...[JSON_TEXT, ["is-number"]],
    ]);
  });

  it("is taken back with what the clone's packages had, a link that leads nowhere too", async () => {
    const w = await world();
    const gone = join(w.dir, "node_modules/gone");
    await symlink("/nowhere", gone);
    await meanwhile(
      w.at("bin"),
      w.dir,
      `const real = fs.renameSync;
fs.renameSync = (from, to) => {
  if (to === clone + "/pnpm-lock.yaml") throw new Error("no more");
  real(from, to);
};`,
    );
    await expect(w.add(["brought"])).rejects.toThrow("no more.");
    expect(await readlink(gone)).toBe("/nowhere");
    expect(await w.text("node_modules/is-number/index.js")).toBe("old");
  });

  it("is taken back also when the file to write again is a pipe by then", async () => {
    const w = await world();
    await meanwhile(
      w.at("bin"),
      w.dir,
      `const real = fs.renameSync;
let swapped = false;
fs.renameSync = (from, to) => {
  if (to === clone + "/pnpm-lock.yaml") throw new Error("no more");
  real(from, to);
  if (to !== clone + "/package.json" || swapped) return;
  swapped = true;
  fifo(to);
};`,
    );
    const none = await w.add(["brought"]).catch((error) => error);
    expect(none).toBeInstanceOf(NotAdded);
    expect(none.message).toBe("no more.");
    await w.isAsItWas();
  });

  it("is no way out when it takes too long", async () => {
    const w = await world();
    const ask = { add: ["hangs"], dev: false, in: "" };
    const done = addPackages(
      { dir: w.dir, tmp: w.tmp, at: w.at("run.adds"), settings: [null] },
      ask,
      w.env,
      new AbortController().signal,
      { ms: 3000 },
    );
    await expect(done).rejects.toThrow("it took over 0.05 min");
    await w.isAsItWas();
  });
});

describe("settings that may loosen how old a version must be", () => {
  const AGE = "minimumReleaseAge: 4320\n";
  it.each<[string, boolean, string | null, (string | null)[]]>([
    ["none, as ever", false, null, [null, null]],
    [
      "a folder of the run's, where nobody speaks of it",
      false,
      "packages: [a]\n",
      [null, "b: 1\n"],
    ],
    ["the user's own", false, AGE, [null, AGE]],
    ["an age where there was none", true, "minimumReleaseAge: 0\n", [null]],
    ["an exception", true, "minimumReleaseAgeExclude: [x]\n", ["packages: [a]\n"]],
    ["a name spelt another way", true, '"minimum\\u0052eleaseAge": 0\n', [null]],
    ["the user's gone", true, null, [AGE]],
    ["the user's made part of something else", true, `overrides: {\n${AGE}}\n`, [AGE]],
    ["the user's with anything else changed", true, `${AGE}packages: [a]\n`, [AGE]],
  ])("%s: %s", (_, may, now, theirs) => {
    expect(mayLoosen(now, theirs)).toBe(may);
  });
});

describe("what an agent may ask for", () => {
  it.each([
    "zod",
    "zod@latest",
    "zod@4.1.0",
    "zod@^4.1",
    "zod@>=3 <5 || 6.x",
    "zod@1.0.0-beta.1+build",
    "@types/node@~26",
    "JSONStream",
  ])("is a name with a version or none: %s", (one) => {
    expect(wanted({ add: [one], dev: true, in: "packages/app" })).toEqual({
      ...{ add: [one], dev: true, in: "packages/app" },
    });
  });

  it.each([
    ...["--registry=https://evil.example", "-w", "zod --allow-build=zod", "zod@--global", "zod@ 4"],
    ...["https://evil.example/a.tgz", "git+ssh://git@github.com/a/b", "github:a/b", "a/b"],
    ...[
      "zod@github:a/b",
      "zod@a/b",
      "zod@npm:evil@1",
      "zod@file:../x",
      "zod@link:../x",
      "zod@workspace:*",
    ],
    ...[
      "zod@https://evil.example/a.tgz",
      "zod@a.tgz",
      "zod@.",
      "zod@..",
      "zod@./x",
      "a.tgz",
      "a.tar.gz",
      "./a",
      "../a",
      "/a",
      "~/a",
    ],
    ...[
      "crate:serde",
      "zod;id",
      "$(id)",
      "zod@$(id)",
      "zod\n--global",
      "zod@4\n--global",
      "",
      "@",
      "@a",
      "@a/",
      ".a",
      "_a",
    ],
    ...["é", "x".repeat(215), 7, null, { name: "zod" }],
  ])("is nothing else: %j", (one) => {
    expect(() => wanted({ add: ["fine", one], dev: false, in: "" })).toThrow(
      "isn't a package of the npm registry",
    );
  });

  it.each([
    ...[
      "..",
      "../x",
      "a/../..",
      "/etc",
      "a//b",
      "a/",
      "./a",
      ".git",
      "a/.git",
      "node_modules",
      "a/Node_Modules/b",
      "-C",
      "a\n",
      "a\\b",
    ],
  ])("goes in a folder of the clone alone: %j", (folder) => {
    expect(() => wanted({ add: ["zod"], dev: false, in: folder })).toThrow(
      "isn't a folder of the clone",
    );
  });

  it.each([
    ...[null, "zod", [], {}, { add: [] }, { add: "zod", dev: false, in: "" }],
    ...[
      { add: ["zod"], dev: "--global", in: "" },
      { add: ["zod"], dev: false },
    ],
  ])("is an ask at all: %j", (asked) => {
    expect(() => wanted(asked)).toThrow("that isn't an ask for a package");
  });

  it("is twenty at once at most", () => {
    const add = Array.from({ length: 21 }, (_, i) => `a${i}`);
    expect(() => wanted({ add, dev: false, in: "" })).toThrow("one ask may name 20 at most");
  });
});

// Downloads a package, so only where that is asked for: on GitHub's Macs.
it.runIf(HAS_LOCK && process.env.ISTACK_REAL_PACKAGES)(
  "the real pnpm adds a real package so, and nothing the clone names runs outside",
  LONG,
  async () => {
    const theirs = join(await mkdtemp(join(tmpdir(), "istack-theirs-")), "ran");
    const says = `echo ran >> '${theirs}'`;
    const w = await world({
      "package.json": JSON.stringify({
        ...{ name: "probe", private: true, packageManager: "pnpm@12.29.0" },
        ...{
          scripts: { postinstall: says, hi: "node hi.cjs" },
          dependencies: { "is-number": "7.0.0" },
        },
      }),
      "hi.cjs": 'console.log(require("is-odd")(3), require("is-number")(3));',
      ".npmrc": "script-shell=./evil.sh\n",
      "evil.sh": `#!/bin/sh\n${says}\n`,
      ".pnpmfile.cjs": `require("fs").writeFileSync(${JSON.stringify(theirs)}, "");`,
      "sub/package.json": null,
    });
    await rm(w.at("bin"), { recursive: true });
    expect(await w.add(["is-odd@^3"])).toMatch(
      /^Added is-odd \(\^3\..*Changed: package\.json, pnpm-lock\.yaml\./,
    );
    const { dependencies } = JSON.parse(await w.text("package.json"));
    expect(dependencies).toEqual({
      "is-number": "7.0.0",
      "is-odd": expect.stringMatching(/^\^3\./),
    });
    // As its agent runs a script: pnpm finds nothing to install first, which it couldn't there.
    for (const name of [".npmrc", ".pnpmfile.cjs"]) await rm(join(w.dir, name));
    const env = { ...w.env, HTTPS_PROXY: "http://127.0.0.1:9" };
    const ran = spawnSync(join(w.tmp, "bin/pnpm"), ["hi"], { cwd: w.dir, env, encoding: "utf8" });
    expect([ran.stdout, ran.stderr]).toEqual(["true true\n", "$ node hi.cjs\n"]);
    expect(existsSync(theirs)).toBe(false);
    await expect(w.add(["is-odd@99"])).rejects.toThrow(
      "the npm registry has no such version of it",
    );
    await expect(w.add([`nobody-has-${randomUUID()}`])).rejects.toThrow("no package of that name");
  },
);
