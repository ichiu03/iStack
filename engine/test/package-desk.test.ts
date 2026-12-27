// An agent asking for packages while it works (package-desk.ts): the program it runs, what that leaves in its
// outbox and what it is told, with a pretend pnpm and registry behind the real sandbox where there is one.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakePackages, HAS_LOCK, LOCKFILE, meanwhile } from "../../test-support/packages-fake.ts";
import { outbox, playbooksDir, runEnv } from "../src/conductor/claude-worker.ts";
import { makeTemp } from "../src/conductor/isolation.ts";
import { dropAdds, howToAdd, PackageDesk } from "../src/conductor/package-desk.ts";

const LONG = { timeout: 60_000 };
const SESSION = "5f0e7a52-0000-4000-8000-000000000000";
const desks: PackageDesk[] = [];
afterEach(async () => {
  await Promise.all(desks.splice(0).map((desk) => desk.close()));
});

/** A run at work with its desk open, and its agent's own command. */
async function world({ waitMs = 40_000, evil = "" } = {}) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-adds-")));
  const [clone, log] = [join(dir, "clone"), join(dir, "issue-7-1.log")];
  await mkdir(clone);
  const files = {
    "package.json": "{}",
    "pnpm-lock.yaml": LOCKFILE,
    ...(evil && { "evil.sh": evil }),
  };
  for (const [name, text] of Object.entries(files)) await writeFile(join(clone, name), text);
  await mkdir(playbooksDir(log));
  await mkdir(outbox(log));
  await fakePackages(join(dir, "bin"));
  vi.stubEnv("ISTACK_CLAUDE_TEMP", await mkdtemp(join(dir, "claude-")));
  const tmp = await makeTemp({ log, session: SESSION }, clone, "[user]\n");
  const env = runEnv(
    { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` },
    tmp,
    clone,
    SESSION,
  );
  const lines: string[] = [];
  const desk = new PackageDesk(
    { log, clone, tmp, env, settings: [null], say: (line) => lines.push(line) },
    { lookMs: 20, waitMs },
  );
  desks.push(desk);
  await desk.open();
  const program = /`node (\S+) /.exec(howToAdd(log))?.[1] ?? "";
  const run = async (...words: string[]) => {
    const child = spawn(process.execPath, [program, ...words], { cwd: clone });
    const code = new Promise<number | null>((done) => child.once("close", done));
    const [out, err] = await Promise.all([text(child.stdout), text(child.stderr)]);
    return { out, err, code: await code };
  };
  /** Leaves an ask as the agent's own programs can, and waits for its answer. */
  const leaves = async (id: string, ask: string) => {
    await mkdir(join(outbox(log), "packages"), { recursive: true });
    const [partial, file] = ["x", `${id}.json`].map((name) => join(outbox(log), "packages", name));
    await writeFile(String(partial), ask);
    await rename(String(partial), String(file));
    const answer = join(playbooksDir(log), "packages/answers", `${id}.json`);
    return vi.waitFor(async () => JSON.parse(await readFile(answer, "utf8")), { timeout: 30_000 });
  };
  const json = async () => JSON.parse(await readFile(join(clone, "package.json"), "utf8"));
  return { dir, clone, log, lines, desk, run, leaves, json };
}

describe("an agent's command for a package", LONG, () => {
  it.runIf(HAS_LOCK)("waits until it is there, and says so", async () => {
    const w = await world();
    const { out, code } = await w.run("brought@^2", "--dev");
    expect([out, code]).toEqual([
      expect.stringMatching(/^Added brought \(\^2\.1\.0\), ready to import/),
      0,
    ]);
    expect(await w.json()).toEqual({ devDependencies: { brought: "^2.1.0" } });
    expect(existsSync(join(w.clone, "node_modules/brought/index.js"))).toBe(true);
    expect(w.lines).toEqual([expect.stringMatching(/^packages: Added brought/)]);
    // What it was made in is gone.
    await expect.poll(() => readdir(w.dir)).not.toContain("issue-7-1.adds");
  });

  it.runIf(HAS_LOCK)("says why it isn't, and the next is done as ever", async () => {
    const w = await world();
    const { out, code } = await w.run("nobody-has-it");
    expect(out).toMatch(
      /^iStack added nothing: the npm registry has no package of that name\..*The clone is as it was\.\n$/,
    );
    expect([code, await w.json(), existsSync(join(w.clone, "node_modules"))]).toEqual([
      1,
      {},
      false,
    ]);
    const both = await Promise.all([w.run("brought"), w.run("@some/scoped")]);
    expect(both.map((one) => one.code)).toEqual([0, 0]);
    expect(Object.keys((await w.json()).dependencies).sort()).toEqual(["@some/scoped", "brought"]);
  });

  it.runIf(HAS_LOCK)(
    "can be asked again how far it is, when it takes longer than a command may",
    async () => {
      const w = await world({ waitMs: 300, evil: "sleep 2\n" });
      const first = await w.run("brought");
      expect(first.code).toBe(1);
      const again = /iStack is still at it\. .* node \S+ (--wait) (\S+)\n/.exec(first.err) ?? [];
      let last = first;
      while (last.err.includes("still at it")) last = await w.run(...again.slice(1));
      expect(last.out).toContain("Added brought");
      expect(await w.json()).toEqual({ dependencies: { brought: "^2.1.0" } });
    },
  );

  it("is told what it said wrong, and asks nothing then", async () => {
    const w = await world();
    for (const words of [[], ["--registry=https://evil.example", "zod"], ["--wait", "../../x"]]) {
      const { err, code } = await w.run(...words);
      expect([err, code]).toEqual([expect.stringContaining("Usage: node "), 1]);
    }
    expect(await readdir(outbox(w.log))).toEqual([]);
  });

  it("gets no address or option through, and says so", async () => {
    const w = await world();
    const { out, code } = await w.run("zod@github:a/b");
    expect([out, code]).toEqual([
      expect.stringMatching(
        /^iStack added nothing: "zod@github:a\/b" isn't a package of the npm registry.*Nothing from git/,
      ),
      1,
    ]);
    expect((await w.run("--", "--global")).out).toContain('"--global" isn\'t a package');
  });
});

describe("what an agent leaves in its outbox", LONG, () => {
  it("is answered whatever it is, and nothing is done", async () => {
    const w = await world();
    const asks = {
      nothing: "",
      half: '{"add": ["zod"',
      list: "[]",
      big: `{"add": "${"x".repeat(20_000)}"}`,
    };
    for (const [id, ask] of Object.entries(asks)) {
      const { ok, said } = await w.leaves(id, ask);
      expect([id, ok, said]).toEqual([id, false, expect.stringMatching(/^iStack added nothing/)]);
    }
    expect(await w.json()).toEqual({});
  });

  it("isn't followed when it is a link", async () => {
    const w = await world();
    await writeFile(join(w.dir, "theirs"), '{"add":["brought"],"dev":false,"in":""}');
    await mkdir(join(outbox(w.log), "packages"));
    await symlink(join(w.dir, "theirs"), join(outbox(w.log), "packages/linked.json"));
    const answer = join(playbooksDir(w.log), "packages/answers/linked.json");
    await expect.poll(() => existsSync(answer)).toBe(true);
    expect(JSON.parse(await readFile(answer, "utf8")).ok).toBe(false);
  });

  it("is for the clone it had, not for what a program put in its place", async () => {
    const w = await world();
    await rename(w.clone, join(w.dir, "was"));
    await mkdir(join(w.dir, "theirs"));
    await symlink(join(w.dir, "theirs"), w.clone);
    const { said } = await w.leaves("moved", '{"add":["brought"],"dev":false,"in":""}');
    expect(said).toBe(
      "iStack added nothing: the clone isn't where it was. The clone is as it was.",
    );
    expect(await readdir(join(w.dir, "theirs"))).toEqual([]);
  });

  it("is taken forty times at most", async () => {
    const w = await world();
    const ids = Array.from({ length: 41 }, (_, i) => `a${String(i).padStart(2, "0")}`);
    const answers = [];
    for (const id of ids) answers.push(await w.leaves(id, "{}"));
    expect(answers[39].said).toContain("that isn't an ask for a package");
    expect(answers[40].said).toContain("a run may ask 40 times, and this one has");
  });
});

describe.runIf(HAS_LOCK)("a run that ends while a package is being added", LONG, () => {
  it("leaves the clone as it was, nothing running and nothing half made", async () => {
    const w = await world({ evil: "touch began\n" });
    const asked = w.run("hangs");
    await vi.waitFor(
      () => expect(existsSync(w.log.replace(/log$/, "adds/tree/began"))).toBe(true),
      LONG,
    );
    await w.desk.close();
    expect([await w.json(), await readdir(w.clone)]).toEqual([
      {},
      ["evil.sh", "package.json", "pnpm-lock.yaml"],
    ]);
    expect(await readdir(w.dir)).not.toContain("issue-7-1.adds");
    expect((await asked).out).toMatch(/^iStack added nothing/);
  });

  it("is held up only a moment by what is being put in the clone, and then says that may be half done", async () => {
    const w = await world();
    await meanwhile(
      join(w.dir, "bin"),
      w.clone,
      `after("lstatSync", ([path]) => {
  while (path === clone + "/pnpm-lock.yaml" && fs.existsSync(clone + "/node_modules/.istack-0")) wait();
});`,
    );
    const asked = w.run("brought");
    const half = join(w.clone, "node_modules/.istack-0");
    await vi.waitFor(() => expect(existsSync(half)).toBe(true), LONG);
    const stopped = Date.now();
    await w.desk.close();
    expect(Date.now() - stopped).toBeLessThan(20_000);
    const { out, code } = await asked;
    expect([out, code]).toEqual([expect.stringContaining("which may be half changed"), 1]);
    expect(out).not.toContain("as it was");
  });

  it("takes no more after", async () => {
    const w = await world();
    await w.desk.close();
    await mkdir(join(outbox(w.log), "packages"));
    await writeFile(
      join(outbox(w.log), "packages/late.json"),
      '{"add":["brought"],"dev":false,"in":""}',
    );
    await new Promise((done) => setTimeout(done, 300));
    expect(await readdir(join(playbooksDir(w.log), "packages/answers"))).toEqual([]);
  });
});

it(
  "deletes what an engine that died left of an ask, once what still runs of it is ended",
  LONG,
  async () => {
    const w = await world();
    await w.desk.close();
    const adds = w.log.replace(/log$/, "adds");
    await mkdir(join(adds, "tree"), { recursive: true });
    await writeFile(join(adds, "mark"), "");
    await dropAdds(w.log);
    expect(existsSync(adds)).toBe(false);
  },
);
