// The parts of an engine on two repos, one at a time: what each does while its repo takes no new work, which
// call and which rough version is whose, and the command lines, which take `--repo`.
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { REPO } from "../../test-support/alfred-world.ts";
import { issue, writeWorld } from "../../test-support/github-fake.ts";
import { onPlant, plantedWorld } from "../../test-support/planted-world.ts";
import { problemsWorld, written } from "../../test-support/problems-world.ts";
import { callCopy } from "../../test-support/rough-claude.ts";
import { roughWorld } from "../../test-support/rough-world.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import { VERSION, WEB_REPO, webTry } from "../../test-support/try-web-world.ts";
import { DOCS_TICKET, fakeRunGhBin } from "../../test-support/worker-fake.ts";
import { checkouts } from "../src/calls/checkouts.ts";
import { main as doneCheck } from "../src/review/done-cli.ts";
import { main as review } from "../src/review/review-cli.ts";
import { Tries } from "../src/try/runner.ts";

const SECOND = "octo/second";
const SCRIPTS = { timeout: 60_000 };
const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
  vi.unstubAllEnvs();
});

/** What keeps new work from a repo, until the test lets it. */
function held() {
  const gate = { why: "it is off" as string | null };
  return { gate, holds: async () => gate.why };
}

it("plants nothing in a repo that takes no new work", SCRIPTS, async () => {
  const p = await plantedWorld([onPlant("fix")]);
  closing.push(() => p.close());
  const { gate, holds } = held();
  const plants = p.newPlants({ holds });
  await p.plant(plants);
  expect(p.rows()).toEqual([]);
  gate.why = null;
  await p.plant(plants);
  expect(p.rows()).toMatchObject([{ outcome: "caught" }]);
});

it("drafts nothing of what an agent reported there", SCRIPTS, async () => {
  const x = await problemsWorld([{ answer: written() }]);
  closing.push(() => x.close());
  x.wrong();
  const { gate, holds } = held();
  const problems = x.engine({ holds });
  await x.look(problems);
  expect(await x.claudeCalls()).toEqual([]);
  gate.why = null;
  expect((await x.look(problems)).drafts).toHaveLength(1);
});

it("leaves what a call asked to have made there where the call left it", SCRIPTS, async () => {
  const x = await roughWorld();
  closing.push(() => x.close());
  const { gate, holds } = held();
  const rough = x.engine({ holds });
  const id = await x.ask();
  expect(await x.look(rough)).toEqual([]);
  gate.why = null;
  expect(await x.look(rough)).toMatchObject([{ id, state: "done" }]);
});

it(
  "tells of an ask that names no repo in iStack's own alone, and opens a page for its own repo only",
  SCRIPTS,
  async () => {
    const x = await roughWorld();
    closing.push(() => x.close());
    await writeFile(x.file("settings"), `repo.${SECOND}=on\n`);
    const second = x.engine({ repo: SECOND, own: REPO });
    // One that says no repo can't be made, and that is told once: on a call about iStack's own.
    const ask = { id: "rough-0000000a", does: "make", kind: "sketch", title: "It", ask: "Which?" };
    await mkdir(x.file("rough-asked"));
    await writeFile(x.file("rough-asked/0.json"), JSON.stringify(ask));
    expect(await x.look(second)).toEqual([]);
    expect(await x.look()).toMatchObject([{ id: ask.id, state: "failed" }]);
    const id = await x.ask();
    await x.look();
    expect(x.rough.open({ id }).path).toContain(id);
    expect(() => second.open({ id })).toThrow("there is no such rough version");
  },
);

it(
  "notes the copy that a call is in for that repo alone, and reads each one's own",
  SCRIPTS,
  async () => {
    const x = await roughWorld();
    closing.push(() => x.close());
    const settingsFile = x.file("settings");
    await writeFile(settingsFile, `repo.${SECOND}=on\n`);
    const theirs = await callCopy(x.file("theirs"), SECOND);
    const ours = x.call.copy;
    const seen = async () => {
      const [own, second] = await Promise.all(
        [REPO, SECOND].map((repo) => checkouts({ settingsFile, repo, own: REPO })),
      );
      return [own?.dirs, second?.dirs];
    };
    await x.script("typed-answers.sh", []);
    expect(await seen()).toEqual([[ours], []]);
    x.call.copy = theirs;
    await x.script("typed-answers.sh", []);
    expect(await seen()).toEqual([[ours], [theirs]]);
  },
);

/** A settings file with the second repo on, which the commands read. */
async function settings(text = `repo.${SECOND}=on\n`) {
  const dir = await mkdtemp(join(tmpdir(), "istack-both-"));
  await writeFile(join(dir, "settings"), text);
  vi.stubEnv("ISTACK_SETTINGS", join(dir, "settings"));
  return dir;
}

/** The repo a command first asks GitHub about, or why it asked nothing. */
async function askedOf(command: (gh: (args: string[]) => Promise<string>) => Promise<unknown>) {
  let first = "";
  const why = await command(async (args) => {
    first ||= args.join(" ");
    throw new Error("no more");
  }).catch((error: Error) => error.message);
  return /repos\/([^/]+\/[^/ ]+)|-R (\S+)/.exec(first)?.slice(1).find(Boolean) ?? why;
}
const COMMANDS: Record<
  string,
  (args: string[], gh: (a: string[]) => Promise<string>) => Promise<unknown>
> = {
  "done-check": (args, gh) => doneCheck(["--pr", "7", ...args], gh),
  review: (args, gh) => review(["--pr", "7", ...args], gh),
};

it.each(Object.keys(COMMANDS))("`%s --repo` is about that repo, once it is on", async (name) => {
  const run = COMMANDS[name] as (typeof COMMANDS)[string];
  const about = (...args: string[]) => askedOf((gh) => run(args, gh));
  await settings();
  expect(await about("--repo", "Octo/Second")).toBe(SECOND);
  expect(await about("--repo", "octo/third")).toBe(
    "--repo must be one iStack is on for, not octo/third",
  );
  const own = await about();
  await settings(`repo.${SECOND}=off\n`);
  expect(await about("--repo", SECOND)).toBe(`--repo must be one iStack is on for, not ${SECOND}`);
  expect([own, await about()]).toEqual([expect.not.stringContaining("octo"), own]);
});

it(
  "opens the version of the repo it is asked for, by that repo's own kind of app",
  SCRIPTS,
  async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-both-try-")));
    const { env, head, opened, copies } = await webTry(dir);
    // iStack's own is another one.
    const registry = await readFile(env.ISTACK_REGISTRY, "utf8");
    await writeFile(env.ISTACK_REGISTRY, registry.replace(/^repo: .*$/m, `repo: ${REPO}`));
    await writeFile(env.ISTACK_SETTINGS, `repo.${WEB_REPO}=on\n`);
    const tries = new Tries({ env, repo: WEB_REPO });
    closing.push(() => tries.close());
    tries.start(7, head);
    await vi.waitFor(() => expect(["open", "failed"]).toContain(tries.state?.phase), 40_000);
    expect(tries.state).toMatchObject({ phase: "open" });
    expect(await (await fetch(opened()[1] ?? "")).text()).toContain(VERSION);
    await tries.end();
    expect([tries.state?.phase, await copies()]).toEqual(["closed", []]);
  },
);

it(
  "`conductor sync` and `route` keep and route the tickets of the repo they are asked for",
  SCRIPTS,
  async () => {
    const dir = await settings();
    const file = (name: string) => join(dir, name);
    await writeWorld(file("world.json"), issue(7, DOCS_TICKET));
    await writeFile(file("prs.json"), "{}");
    await fakeRunGhBin(dir, file("world.json"), file("prs.json"), SECOND);
    const cli = join(import.meta.dirname, "..", "src", "conductor", "cli.ts");
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, ISTACK_DB: file("store.db") };
    const run = (...args: string[]) =>
      promisify(execFile)(process.execPath, [cli, ...args], { env });
    await run("sync", "--repo", SECOND);
    await run("route", "--repo", SECOND);
    expect(storeAt(file("store.db"), (s) => s.tickets())).toMatchObject([
      { repo: SECOND, number: 7, state: "awaiting_approval" },
    ]);
    await expect(run("sync", "--repo", "octo/third")).rejects.toThrow(
      "must be one iStack is on for",
    );
  },
);
