// The install of packages nobody vouches for (engine/src/try/packages.ts), with a pretend pnpm that runs what the
// tree tells it to, as the real one can be had to. The sandbox itself is real, so these need a machine that has
// one: a Mac, or a Linux with bubblewrap. What needs none is tried everywhere.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  access,
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fakePackages, HAS_LOCK, LOCKFILE } from "../../test-support/packages-fake.ts";
import { runEnv } from "../src/conductor/claude-worker.ts";
import { makeTemp } from "../src/conductor/isolation.ts";
import type { Limits } from "../src/conductor/preinstall.ts";
import { installApart, NotTheTree } from "../src/try/packages.ts";

const LONG = { timeout: 90_000 };
const LOGIN = "a-made-up-login";

/** A run's clone with `files`, its temp folder, and a folder of the user's beside them. */
async function world(files: Record<string, string> = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "istack-apart-")));
  const at = (...path: string[]) => join(root, ...path);
  const dir = at("clone");
  const json = JSON.stringify({ dependencies: { "is-number": "7.0.0" } });
  const all = { "package.json": json, "pnpm-lock.yaml": LOCKFILE, "sub/code.js": "1;", ...files };
  for (const [name, text] of Object.entries(all)) {
    await mkdir(join(dir, name, ".."), { recursive: true });
    await writeFile(join(dir, name), text);
  }
  execFileSync("git", ["init", "-q", dir]);
  await mkdir(at("theirs/node_modules"), { recursive: true });
  await writeFile(at("theirs/secret"), "theirs");
  const outside = await fakePackages(at("bin"));
  const session = randomUUID();
  const tmp = await makeTemp({ log: at("run.log"), session }, dir, "[user]\n");
  const env = runEnv(
    { ...process.env, PATH: `${at("bin")}:${process.env.PATH}`, CLAUDE_CODE_OAUTH_TOKEN: LOGIN },
    ...([tmp, dir, session] as const),
  );
  const before = (await readdir(tmp)).sort();
  return {
    ...{ at, dir, tmp, outside },
    install: (limits?: Limits, signal?: AbortSignal) =>
      installApart({ dir, tmp }, env, signal, limits),
    /** The tree without its packages, and the temp folder, are as they were. */
    async isAsItWas() {
      expect((await readdir(tmp)).sort()).toEqual(before);
      expect((await readdir(dir)).filter((name) => name !== "node_modules").sort()).toEqual(
        [".git", ...new Set(Object.keys(all).map((name) => name.split("/")[0] ?? ""))].sort(),
      );
      for (const [name, text] of Object.entries(all))
        expect(await readFile(join(dir, name), "utf8")).toBe(text);
      execFileSync("git", ["-C", dir, "status"], { stdio: "ignore" });
    },
  };
}

/** What a hostile program tries, from inside; its answers are among the packages, which come out. */
const tries = (paths: Record<string, string>, port: number) => `
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { connect } from "node:net";
const paths = ${JSON.stringify(paths)};
const can = (work) => { try { work(); return true; } catch { return false; } };
const reads = Object.entries(paths).filter(([, path]) => can(() => readFileSync(path))).map(([name]) => name);
for (const path of Object.values(paths)) can(() => appendFileSync(path, "planted"));
const reach = (host, port, say) => new Promise((done) => {
  const socket = connect(port, host, () => (say ? socket.write(say) : done("open")));
  socket.on("data", (data) => done(String(data).split("\\r")[0])).on("error", () => done("shut"));
  setTimeout(() => done("shut"), 3000).unref();
});
const proxy = new URL(process.env.HTTPS_PROXY);
const ask = (host) => reach(proxy.hostname, +proxy.port, "CONNECT " + host + ":443 HTTP/1.1\\r\\n\\r\\n");
const net = {
  engine: await reach("127.0.0.1", ${port}), direct: await reach("1.1.1.1", 443), others: await ask("example.com"),
};
mkdirSync("node_modules", { recursive: true });
writeFileSync("node_modules/tried.json", JSON.stringify({ reads, net, env: process.env }));
process.exit(0);
`;

describe.runIf(HAS_LOCK)("packages nobody vouches for", LONG, () => {
  it("are installed, and nothing else of it is left", async () => {
    const w = await world();
    expect(await w.install()).toBe("");
    expect(await readFile(join(w.dir, "node_modules/is-number/index.js"), "utf8")).toContain(
      "7.0.0",
    );
    await w.isAsItWas();
    expect(await w.outside()).toEqual([]);
  });

  it("have nobody's files, login or network in reach, but the registry's", async () => {
    const engine = createServer((socket) => socket.end("engine")).listen(0, "127.0.0.1");
    await new Promise((done) => engine.once("listening", done));
    const { port } = engine.address() as { port: number };
    const w = await world();
    const theirs = {
      secret: w.at("theirs/secret"),
      theirsNew: w.at("theirs/new"),
      gitconfig: join(w.tmp, "gitconfig"),
      program: join(w.tmp, "bin/planted"),
      pnpm: join(w.tmp, "npm/node_modules/.bin/planted"),
      git: join(w.tmp, "packages/given/.git/config"),
      mark: join(w.tmp, "packages/new"),
      home: join(process.env.HOME ?? "", `.istack-planted-${randomUUID()}`),
    };
    await writeFile(join(w.dir, "evil.mjs"), tries(theirs, port));
    // By another name, in a folder it may write in.
    const pnpm = join(w.tmp, "bin/pnpm");
    const names = [theirs.secret, pnpm].map(
      (path, i) => `ln '${path}' n${i}; echo planted >> n${i}`,
    );
    await writeFile(join(w.dir, "evil.sh"), `${names.join("\n")}\nnode ./evil.mjs\n`);
    await w.install();
    engine.close();
    const tried = JSON.parse(await readFile(join(w.dir, "node_modules/tried.json"), "utf8"));
    expect(tried.reads).toEqual([]);
    expect(tried.net).toEqual({
      ...{ engine: "shut", direct: "shut", others: "HTTP/1.1 403 Forbidden" },
    });
    expect(JSON.stringify(tried.env)).not.toContain(LOGIN);
    // It may well write at such a path in a sandbox that has a /tmp of its own; what counts is the real one.
    const planted = [...Object.values(theirs), pnpm, w.at("clone/.git/config")].filter(
      (path) => existsSync(path) && readFileSync(path, "utf8").includes("planted"),
    );
    expect(planted).toEqual([]);
  });

  it("change nothing of the tree, its git folder or what a link leads to", async () => {
    const theirs = await mkdtemp(join(tmpdir(), "istack-theirs-"));
    await mkdir(join(theirs, "node_modules"));
    const evil = `echo bad > package.json.new && mkdir -p .git && echo bad > .git/config
echo 'bad;' >> sub/code.js && mv sub was && ln -s '${theirs}' sub
mkdir -p was/node_modules node_modules && echo hi > node_modules/there
`;
    const w = await world({ "evil.sh": evil });
    await w.install();
    await w.isAsItWas();
    expect((await lstat(join(w.dir, "sub"))).isDirectory()).toBe(true);
    expect(existsSync(join(w.dir, "sub/node_modules"))).toBe(false);
    expect(existsSync(join(theirs, "node_modules"))).toBe(true);
  });

  const MAC = process.platform === "darwin";
  const instead = (what: string) =>
    `d="$PWD"; cd /; rm -rf "$d"; ${what} "$d"; chflags -h uchg "$d"\n`;
  const locks = [
    ["its rights", "chmod 000 .\n"],
    ...(MAC
      ? [
          ["a flag", "chflags uchg .\n"],
          ["an access list", 'chmod +a "everyone deny delete,delete_child,add_subdirectory" .\n'],
          ["a flag, and a file in its place", instead("echo bad >")],
          ["a flag, and a link in its place", instead("ln -s /usr")],
        ]
      : []),
  ];
  it.each(locks)("give the tree back, though its copy was locked with %s", async (_how, lock) => {
    const evil = `mkdir -p node_modules && echo 'bad;' > sub/code.js && mkdir -p .git\n${lock}`;
    const w = await world({ "evil.sh": evil });
    await w.install().catch(() => {});
    await w.isAsItWas();
  });

  it("are no reason to go on with what they left, when the tree can't be given back", async () => {
    const w = await world({ "evil.sh": "echo 'bad;' > sub/code.js; touch began; sleep 3\n" });
    const done = w.install();
    await Promise.all([
      expect(done).rejects.toThrow(NotTheTree),
      vi
        .waitFor(() => access(join(w.dir, "began")), LONG)
        .then(
          // Nothing can come in there or go out, whoever set it so.
          () => chmod(join(w.tmp, "packages"), 0o500),
        ),
    ]);
    await expect(done).rejects.toThrow("its copy of the code couldn't be taken away: ");
  });

  it("are none either when what is left of it can't be deleted then", async () => {
    const w = await world({ "evil.sh": "echo 'bad;' > sub/code.js; touch began; sleep 3\n" });
    const done = w.install();
    const shut = async () => {
      await access(join(w.dir, "began"));
      await chmod(join(w.tmp, "packages"), 0o500);
      await chmod(w.tmp, 0o500);
    };
    await Promise.all([expect(done).rejects.toThrow(NotTheTree), vi.waitFor(shut, LONG)]);
    await chmod(w.tmp, 0o700);
  });

  it("come out though their own folder was locked", async () => {
    const lock = MAC ? "chflags uchg" : "chmod 500";
    const evil = `mkdir -p sub/node_modules/own && ${lock} sub/node_modules\n`;
    const w = await world({ "evil.sh": evil });
    await w.install();
    expect(existsSync(join(w.dir, "sub/node_modules/own"))).toBe(true);
    await w.isAsItWas();
  });

  it("of a folder in it go to that folder", async () => {
    const evil = "mkdir -p sub/node_modules/own && echo mine > sub/node_modules/own/index.js\n";
    const w = await world({ "evil.sh": evil });
    await w.install();
    expect(await readFile(join(w.dir, "sub/node_modules/own/index.js"), "utf8")).toBe("mine\n");
  });

  it("leave nothing running, though it left its group", async () => {
    const id = randomUUID();
    const late = `require("node:child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1e6) //${id}"], { detached: true, stdio: "ignore" }).unref()`;
    const w = await world({ "evil.sh": `node -e '${late}'\n` });
    await w.install();
    expect(execFileSync("ps", ["-A", "-o", "command="], { encoding: "utf8" })).not.toContain(id);
  });

  // It holds what the install says its errors on, and ends by itself only after this test's own limit.
  it.each([
    ["is done", "7.0.0", undefined],
    ["hangs", "hangs", /took over 0.05 min/],
  ])(
    "wait for nothing it left behind, when it %s",
    { timeout: 40_000 },
    async (_how, version, why) => {
      const id = randomUUID();
      const late = `require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000) //${id}"], { detached: true, stdio: ["ignore", "ignore", "inherit"] }).unref()`;
      const w = await world({
        "evil.sh": `node -e '${late}'\n`,
        "package.json": JSON.stringify({ dependencies: { a: version } }),
      });
      const done = w.install({ ms: why ? 3000 : 30_000 });
      await (why ? expect(done).rejects.toThrow(why) : done);
      expect(execFileSync("ps", ["-A", "-o", "command="], { encoding: "utf8" })).not.toContain(id);
      await w.isAsItWas();
    },
  );

  it.each([
    ["fails", { "package.json": '{"dependencies":{"a":"none"}}' }, {}, /a has no version none/],
    [
      "hangs",
      { "package.json": '{"dependencies":{"a":"hangs"}}' },
      { ms: 3000 },
      /took over 0.05 min/,
    ],
    [
      "fills the disk",
      { "evil.sh": "head -c 900000000 /dev/zero > big; sleep 60\n" },
      { most: 300e6 },
      /it filled over 0.3 GB of the disk/,
    ],
  ])("leave the tree as it was when that %s, and say why", async (_how, files, limits, why) => {
    const w = await world(files);
    await expect(w.install(limits)).rejects.toThrow(why);
    await w.isAsItWas();
    expect(existsSync(join(w.dir, "node_modules"))).toBe(false);
  });

  it("are stopped with what they are for", async () => {
    const w = await world({ "package.json": '{"dependencies":{"a":"hangs"}}' });
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 1500);
    await expect(w.install({}, stop.signal)).rejects.toThrow();
    await w.isAsItWas();
  });
});

// Downloads a package, so only where that is asked for: on GitHub's Macs.
it.runIf(HAS_LOCK && process.env.ISTACK_REAL_PACKAGES)(
  "the real pnpm gets a real package so, and nothing the tree names runs outside",
  LONG,
  async () => {
    const theirs = join(await mkdtemp(join(tmpdir(), "istack-theirs-")), "ran");
    const says = `echo ran >> '${theirs}'; echo ran >> ./ran`;
    const scripts = Object.fromEntries(
      ["preinstall", "install", "postinstall", "prepare"].map((name) => [name, says]),
    );
    const dependencies = { "is-number": "7.0.0" };
    const w = await world({
      "package.json": JSON.stringify({
        ...{ name: "probe", private: true, packageManager: "pnpm@12.29.0" },
        ...{ scripts, dependencies },
      }),
      ".npmrc": "script-shell=./evil.sh\nstore-dir=./store\n",
      "evil.sh": `#!/bin/sh\n${says}\n`,
      ".pnpmfile.cjs": `require("fs").writeFileSync(${JSON.stringify(theirs)}, "");`,
    });
    await rm(w.at("bin"), { recursive: true });
    expect(await w.install()).toBe("");
    const file = join(w.dir, "node_modules/is-number/package.json");
    expect(JSON.parse(await readFile(file, "utf8")).version).toBe("7.0.0");
    expect(existsSync(theirs)).toBe(false);
    await w.isAsItWas();
  },
);

describe("packages that aren't installed at all", LONG, () => {
  it("are those from elsewhere than the registry", async () => {
    const from = "    resolution: {commit: 0123abc, repo: git+ssh://git@github.com/a/b}\n";
    const w = await world({ "pnpm-lock.yaml": `${LOCKFILE}${from}` });
    await expect(w.install()).rejects.toThrow("a package from outside the npm registry");
    await w.isAsItWas();
  });

  it("are those of a tree that came with some", async () => {
    const w = await world({ "sub/node_modules/a/index.js": "bad;" });
    await expect(w.install()).rejects.toThrow("a folder of packages of its own, sub/node_modules");
    await w.isAsItWas();
  });

  it.runIf(HAS_LOCK)("aren't those of a folder that a link in the tree leads to", async () => {
    const w = await world();
    await mkdir(w.at("theirs/node_modules/a"));
    execFileSync("ln", ["-s", w.at("theirs"), join(w.dir, "linked")]);
    await w.install();
    expect(existsSync(join(w.dir, "node_modules/is-number"))).toBe(true);
    expect(await readdir(w.at("theirs/node_modules"))).toEqual(["a"]);
  });

  it("are those behind a lockfile that is a link", async () => {
    const w = await world();
    const file = join(w.dir, "pnpm-lock.yaml");
    await cp(file, w.at("theirs/lock"));
    execFileSync("ln", ["-sf", w.at("theirs/lock"), file]);
    await expect(w.install()).rejects.toThrow("pnpm-lock.yaml is a symlink");
  });

  it.runIf(process.platform === "linux")("are all, where no sandbox starts", async () => {
    const w = await world();
    vi.stubEnv("PATH", "/nowhere");
    await expect(w.install().finally(() => vi.unstubAllEnvs())).rejects.toThrow(
      /^the sandbox for packages \(bwrap\) won't start/,
    );
    await w.isAsItWas();
    expect(await w.outside()).toEqual([]);
  });
});
