// A ticket's run that needs a package while it works: the real adapter, runner and git, a pretend Claude that asks
// for it as an agent does, and a pretend pnpm and registry behind the real sandbox. And that run paused, or its
// engine killed, in the middle of it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { killedWorld } from "../../test-support/killed-world.ts";
import { fakePackages, HAS_LOCK, LOCKFILE } from "../../test-support/packages-fake.ts";
import { atWork, pause } from "../../test-support/piece-limit.ts";
import { closeWorlds, OWN, ranWorld, WHOLE } from "../../test-support/piece-world.ts";

const LONG = { timeout: 90_000 };
const wait = { timeout: 40_000, interval: 50 };
const closes: (() => Promise<void>)[] = [];
afterEach(async () => {
  await closeWorlds();
  for (const close of closes.splice(0)) await close();
});

/** Shell that writes a file as it is, and one that asks for a package as the brief says, and keeps the answer. */
const file = (name: string, text: string) => `cat > '${name}' <<'END'\n${text}\nEND\n`;
const asks = (name: string) =>
  `node "\${box%.out}.playbooks/packages/add.ts" '${name}' > "$here/said-$n" 2>&1\n`;
/** Every command line there is. */
const running = () => execFileSync("ps", ["-A", "-ww", "-o", "command="], { encoding: "utf8" });
const REPO = `${file("package.json", '{"name":"theirs"}')}${file("pnpm-lock.yaml", LOCKFILE)}${file(".gitignore", "node_modules\nevil.sh\nbegan")}`;

describe.runIf(HAS_LOCK)("a run whose work needs a package", LONG, () => {
  it("has it while it goes on, and hands it in with its work", async () => {
    const uses = `${file("uses.cjs", 'console.log(require("brought"))')}node uses.cjs > "$here/found" 2>&1\n`;
    const w = await ranWorld([`${REPO}${asks("brought@^2")}${uses}${WHOLE}`], { packages: true });
    expect(readFileSync(w.file("said-1"), "utf8")).toContain("Added brought (^2.1.0)");
    expect(readFileSync(w.file("found"), "utf8")).toBe("brought ^2.1.0\n");
    await w.settle();
    expect(w.state()).toBe("in_review");
    const handed = (path: string) => w.github.git("show", `${OWN}:${path}`);
    expect(JSON.parse(handed("package.json")).dependencies).toEqual({ brought: "^2.1.0" });
    expect(handed("pnpm-lock.yaml")).toContain("brought@2.1.0:");
    expect(w.github.git("ls-tree", "-r", "--name-only", OWN)).not.toContain("node_modules");
  });

  it("is told what can't be had, and that is no failed try", async () => {
    const w = await ranWorld([`${REPO}${asks("nobody-has-it")}${WHOLE}`], { packages: true });
    expect(readFileSync(w.file("said-1"), "utf8")).toMatch(
      /^iStack added nothing: the npm registry has no package of that name\./,
    );
    await w.settle();
    expect([w.state(), w.attempts().length]).toEqual(["in_review", 1]);
    expect(w.read((s) => s.failedTries(KEY.repo, KEY.number))).toBe(0);
    expect(JSON.parse(w.github.git("show", `${OWN}:package.json`))).toEqual({ name: "theirs" });
  });

  it("isn't given one by settings it changed to let in what is too new", async () => {
    const lax = file("pnpm-workspace.yaml", "minimumReleaseAge: 0");
    const back = `rm pnpm-workspace.yaml\n${asks("brought").replace("said-", "then-")}`;
    const w = await ranWorld([`${REPO}${lax}${asks("brought")}${back}${WHOLE}`], {
      packages: true,
    });
    expect(readFileSync(w.file("said-1"), "utf8")).toContain("which only the user may change");
    expect(readFileSync(w.file("then-1"), "utf8")).toContain("Added brought");
  });

  it("that is paused meanwhile goes on later with its files as they were", async () => {
    const hangs = `${REPO}${file("evil.sh", "touch began")}${asks("hangs")}`;
    const next = `cat package.json > "$here/json"; rm evil.sh\n${asks("brought")}${WHOLE}`;
    const w = await atWork(`(\n${hangs}) &\n`, [next], { packages: true });
    const { log } = w.attempts()[0] as { log: string };
    const adds = log.replace(/log$/, "adds");
    await expect.poll(() => existsSync(join(adds, "tree/began")), wait).toBe(true);
    await pause(w);
    expect([existsSync(adds), running()]).toEqual([false, expect.not.stringContaining(adds)]);
    w.pass(12 * 60 * 60_000);
    await w.go();
    expect(readFileSync(w.file("json"), "utf8")).toBe('{"name":"theirs"}\n');
    expect(readFileSync(w.file("said-2"), "utf8")).toContain("Added brought");
  });

  it("whose engine dies meanwhile leaves its next run none of it", async () => {
    // The clone and what is beside its log are at the same place in folders of their own.
    const ask = `node "$(pwd | sed 's,\\(.*\\)/work/,\\1/runs/,').playbooks/packages/add.ts" hangs &\n`;
    const first = `${REPO}${file("evil.sh", "touch began")}${ask}`;
    const x = await killedWorld({ does: first, act: "hangs" }, { does: ":", act: "hangs" });
    closes.push(() => x.close());
    await fakePackages(x.w.bin);
    const engine = await x.engine();
    const adds = () => String(x.attempts()[0]?.log).replace(/log$/, "adds");
    await expect.poll(() => existsSync(join(adds(), "tree/began")), wait).toBe(true);
    const left = x.state(1);
    await x.kill(engine);
    await x.engine();
    await expect.poll(() => x.works(2), wait).toBe(true);
    const { files } = x.state(2);
    expect(files["package.json"]).toBe(left.files["package.json"]);
    expect(files["pnpm-lock.yaml"]).toBe(left.files["pnpm-lock.yaml"]);
    expect(Object.keys(files).filter((path) => path.includes("hangs"))).toEqual([]);
    await expect.poll(() => existsSync(adds()), wait).toBe(false);
    expect(running()).not.toContain(adds());
  });
});
