// The engine opening the app for a worker on a Mac (proof-desk.ts): what it runs, with what, and what
// comes back. The worker's prove.ts here is a stand-in that says what it was given; the real one is asked
// for in e2e/prove.spec.ts, and the lock is proven on a Mac (test-support/shown/mac-proof.ts).
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rename, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { outbox, sandboxFor } from "../src/conductor/claude-worker.ts";
import { PROVE } from "../src/conductor/evidence.ts";
import { answersDir, Desk, type DeskPlaces, dropDesk } from "../src/conductor/proof-desk.ts";
import { toolProgram } from "../src/conductor/prove-tool.ts";
import { askId } from "../src/prove/web-setting.ts";
import { endLeft } from "../src/try/left.ts";
import { type LockPlaces, locked, lockProfile } from "../src/try/lock.ts";

vi.mock("../src/try/left.ts", { spy: true });

const TOKEN = "a-made-up-login";
/** Leaves a proof with its arguments, steps and environment, and prints a line. */
const SAYS = `import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [name, ...rest] = process.argv.slice(2);
const steps = rest.find((one) => one.endsWith(".txt"));
mkdirSync(process.env.EVIDENCE + "/" + name);
const said = { rest, steps: readFileSync(steps, "utf8"), env: process.env, cwd: process.cwd() };
writeFileSync(process.env.EVIDENCE + "/" + name + "/proof.json", JSON.stringify(said));
console.log("\\u001b[32mIt worked");
process.exitCode = name === "fails" ? 1 : 0;
`;
/** Never ends, and starts another that has left its group and never ends either. */
const HANGS = `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
writeFileSync(process.env.EVIDENCE + "/pids", process.pid + " " + other.pid);
setInterval(() => {}, 1000);
`;

/** On a Mac each ask ends with a look at every program there is (try/left.ts), which takes a while. */
const SLOW = { timeout: 60_000 };

let dir: string;
let log: string;
let desk: Desk | undefined;
/** The lock it asked for at each opening, whose profile a Mac's sandbox-exec is handed. */
const locks: LockPlaces[] = [];
const said: string[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-desk-"));
  log = join(dir, "runs", "issue-7-1.log");
  said.length = 0;
  locks.length = 0;
});
afterEach(async () => {
  await desk?.close();
  await dropDesk(log);
});

/** Opens a desk that looks often, and keeps the lock it asks for. */
async function start(places: Omit<DeskPlaces, "log" | "session" | "say">, timing: object) {
  desk = new Desk(
    { ...places, log, session: "s", say: (line) => said.push(line) },
    { lookMs: 20, ...timing },
    (command, places) => {
      locks.push(places);
      return locked(command, places);
    },
  );
  await desk.open();
}

/** A desk for a worker whose prove.ts is `script`. */
async function open(script = SAYS, timing = {}): Promise<void> {
  const clone = join(dir, "clone");
  await mkdir(join(clone, dirname(PROVE)), { recursive: true });
  await writeFile(join(clone, PROVE), script);
  await mkdir(join(outbox(log), "asks"), { recursive: true });
  const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, GH_TOKEN: TOKEN };
  await start({ clone, env }, timing);
}
const ASK = { name: "approve", at: null, steps: "see card:901\n", look: null };
const leave = (id: string, text: string) =>
  writeFile(join(outbox(log), "asks", `${id}.json`), text);
/** What the desk answers to `ask`. */
async function answer(ask: object | string, id = "one") {
  await leave(id, typeof ask === "string" ? ask : JSON.stringify(ask));
  return answered(id);
}
async function answered(id: string) {
  const file = join(answersDir(log), `${id}.json`);
  await expect.poll(() => existsSync(file), { timeout: 30_000 }).toBe(true);
  return JSON.parse(readFileSync(file, "utf8")) as { status: number; said: string };
}
const proof = (id = "one") =>
  JSON.parse(readFileSync(join(answersDir(log), id, "proof.json"), "utf8"));

describe("the app opened for a worker", SLOW, () => {
  it("is its own prove.ts with its steps, whose proof and words it can read", async () => {
    await open();
    expect(await answer(ASK)).toEqual({ status: 0, said: "It worked\n" });
    expect(proof()).toMatchObject({ steps: ASK.steps, cwd: realpathSync(join(dir, "clone")) });
    const more = { ...ASK, name: "fails", at: "a".repeat(40), look: "kitchen" };
    expect(await answer(more, "two")).toMatchObject({ status: 1 });
    expect(proof("two").rest).toEqual(["--at", "a".repeat(40), expect.any(String), "kitchen"]);
  });

  it("goes on with the next ask when an answer can't be written, and says so", async () => {
    await open();
    await mkdir(join(answersDir(log), "one.json")); // no file can take its place, as none can on a full disk
    await leave("one", JSON.stringify(ASK));
    expect(await answer(ASK, "two")).toEqual({ status: 0, said: "It worked\n" });
    expect(said).toEqual([
      "opens the app for it: approve",
      expect.stringMatching(/^couldn't leave it the answer: .*one\.json/),
      "opens the app for it: approve",
    ]);
  });

  it("has no login, shows no window, and keeps its files in its own room", async () => {
    await open();
    await answer(ASK);
    const { env } = proof();
    expect(JSON.stringify(env)).not.toContain(TOKEN);
    expect(env).toMatchObject({ ISTACK_NO_FOCUS: "1", SANDBOX_RUNTIME: "1" });
    expect(env.GIT_ALLOW_PROTOCOL).toBe("file");
    for (const name of ["HOME", "TMPDIR", "EVIDENCE", "XDG_CACHE_HOME"])
      expect(env[name]).toMatch(new RegExp(`^${dir}/runs/issue-7-1.desk/in/room`));
    expect(env.PROVE_DESK).toBeUndefined(); // it does the steps itself
  });

  it.each<[string, object | string]>([
    ["a name that leads elsewhere", { ...ASK, name: "../../approve" }],
    ["a name that is an option", { ...ASK, name: "--run" }],
    ["a commit that is an option", { ...ASK, at: "--run" }],
    ["a look there isn't", { ...ASK, look: "/etc" }],
    ["steps that are none", { ...ASK, steps: ["see"] }],
    ["what isn't JSON", "see card:901"],
    ["nothing", "null"],
  ])("isn't opened for %s", async (_, ask) => {
    await open();
    const { status, said } = await answer(ask);
    expect([status, said]).toEqual([1, "iStack couldn't open the app here: that is not an ask."]);
    expect(existsSync(join(answersDir(log), "one"))).toBe(false);
  });

  it("isn't opened for an ask that is a link, or is too long", async () => {
    await open();
    await writeFile(join(dir, "mine.json"), JSON.stringify(ASK));
    await symlink(join(dir, "mine.json"), join(outbox(log), "asks", "one.json"));
    expect(await answered("one")).toMatchObject({ status: 1 });
    expect(await answer({ ...ASK, steps: "x".repeat(200_000) }, "two")).toMatchObject({
      status: 1,
    });
  });

  it("answers with no folder that is really a link", async () => {
    await open(`import { symlinkSync } from "node:fs";
symlinkSync("/etc", process.env.EVIDENCE + "/approve");`);
    expect(await answer(ASK)).toMatchObject({ status: 0 });
    expect(await readdir(answersDir(log))).toEqual(["one.json"]);
  });

  /** Whether it runs still, as `ps` has it on any machine; one that has ended may wait there to be collected. */
  const isAlive = (pid: number) => {
    try {
      return /^[^Z\s]/.test(String(execFileSync("/bin/ps", ["-o", "stat=", "-p", String(pid)])));
    } catch {
      return false;
    }
  };
  const pids = join("runs", "issue-7-1.desk", "in", "room", "evidence", "pids");
  const started = () => readFileSync(join(dir, pids), "utf8").split(" ").map(Number);

  it("is closed past its time, with whatever it started, and the next ask is still answered", async () => {
    await open(HANGS, { mostMs: 1500 });
    await leave("one", JSON.stringify(ASK));
    await expect.poll(() => existsSync(join(dir, pids)), { timeout: 5000 }).toBe(true);
    const all = started();
    expect(all.map(isAlive)).toEqual([true, true]);
    const { status, said } = await answered("one");
    expect([status, said]).toEqual([1, "\nIt took too long, so iStack closed it."]);
    expect(all.map(isAlive)).toEqual([false, false]);
    await writeFile(join(dir, "clone", PROVE), SAYS);
    expect(await answer(ASK, "two")).toMatchObject({ status: 0 });
  });

  it("is closed with its run, and all of it goes", async () => {
    await open(HANGS);
    await leave("one", JSON.stringify(ASK));
    await expect.poll(() => existsSync(join(dir, pids)), { timeout: 5000 }).toBe(true);
    const all = started();
    await desk?.close();
    expect(all.map(isAlive)).toEqual([false, false]);
    await dropDesk(log);
    expect(existsSync(join(dir, "runs", "issue-7-1.desk"))).toBe(false);
  });
});

/** What the app's own code, all of which may be hostile, does to the folders it may change. */
describe("the app that puts a link in the way", SLOW, () => {
  const LINKS = (where: string) => `import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname } from "node:path";
const { EVIDENCE } = process.env;
const at = ${where};
rmSync(at, { recursive: true });
symlinkSync(readFileSync(process.argv.at(-1), "utf8"), at);`;

  it.each([
    ["its evidence folder", "EVIDENCE", "mine"],
    ["its room", "dirname(EVIDENCE)", "mine"],
    ["its room, to a folder with an evidence folder", "dirname(EVIDENCE)", "mine/more"],
  ])("as %s has nothing it leads to moved, copied or deleted", async (_, where, to) => {
    for (const one of ["approve", "more/evidence/approve"]) {
      await mkdir(join(dir, "mine", one), { recursive: true });
      await writeFile(join(dir, "mine", one, "proof.json"), "the user's");
    }
    const mine = () => readdir(join(dir, "mine"), { recursive: true });
    const was = await mine();
    await open(LINKS(where));
    expect(await answer({ ...ASK, steps: join(dir, to) })).toEqual({ status: 0, said: "" });
    expect(await readdir(answersDir(log))).toEqual(["one.json"]);
    expect(await mine()).toEqual(was);
    // Nor by the next ask, which has a room of its own again, nor when the desk goes.
    await writeFile(join(dir, "clone", PROVE), SAYS);
    expect(await answer(ASK, "two")).toMatchObject({ status: 0 });
    await desk?.close();
    await dropDesk(log);
    expect(await mine()).toEqual(was);
  });
});

describe("the worker that puts a link in the way", SLOW, () => {
  const swap = async (path: string, to: string) => {
    await rename(path, `${path}-away`);
    await symlink(to, path);
  };

  it("as its clone has the app opened no more, which could read what it leads to", async () => {
    await open();
    await mkdir(join(dir, "mine", dirname(PROVE)), { recursive: true });
    await writeFile(join(dir, "mine", PROVE), SAYS);
    await swap(join(dir, "clone"), join(dir, "mine"));
    expect(await answer(ASK)).toEqual({
      ...{ status: 1, said: "iStack couldn't open the app here: the clone isn't where it was." },
    });
    expect(locks).toEqual([]);
  });

  it.each([
    ["asks folder", () => join(outbox(log), "asks")],
    ["outbox", () => outbox(log)],
  ])("as its %s has no ask answered that is elsewhere", async (_, path) => {
    await open();
    await mkdir(join(dir, "mine/asks"), { recursive: true });
    for (const at of ["mine", "mine/asks"]) await writeFile(join(dir, at, "theirs.json"), "null");
    await swap(path(), join(dir, path() === outbox(log) ? "mine" : "mine/asks"));
    // Another run's desk, opened after it, has opened the app by the time it is answered: this one has looked.
    const [mine, mineDesk] = [log, desk];
    log = join(dir, "runs", "issue-8-1.log");
    await open();
    await answer(ASK);
    await desk?.close();
    await dropDesk(log);
    [log, desk] = [mine, mineDesk];
    expect(await readdir(answersDir(log))).toEqual([]);
  });
});

it(
  "opens the app for a run 60 times at most, and says so at once to one that asks for more",
  SLOW,
  async () => {
    await open();
    for (let i = 100; i < 160; i += 1) await leave(String(i), "null");
    expect(await answered("159")).toMatchObject({ said: expect.stringContaining("not an ask") });
    expect(await answer(ASK, "one-more")).toEqual({
      status: 1,
      said: "iStack couldn't open the app here: a run may ask for it 60 times, and this one has.",
    });
    expect(locks).toEqual([]);
  },
);

it(
  "is opened behind a lock that lets it change its room alone, and reach no network",
  SLOW,
  async () => {
    await open();
    await answer(ASK);
    const [places, ...more] = locks;
    expect(more).toEqual([]);
    const real = realpathSync(dir);
    const inside = join(real, "runs/issue-7-1.desk/in");
    const rules = lockProfile(places as LockPlaces).split("\n");
    const starting = (start: string) => rules.filter((rule) => rule.startsWith(start));
    expect(starting("(allow file-read* file-write*")).toEqual([
      `(allow file-read* file-write* (subpath "${inside}/room"))`,
    ]);
    expect(starting("(allow file-write-data (literal")).toEqual([
      `(allow file-write-data (literal "${inside}/mark"))`,
    ]);
    const [reads = ""] = starting("(allow file-read* (subpath").filter((one) => one.includes(real));
    const named = [...reads.matchAll(/"([^"]*)"/g)].map(([, path = ""]) => path);
    expect(named.filter((path) => path.startsWith(real))).toEqual([
      join(inside, "steps.txt"),
      join(real, "clone"),
    ]);
    expect(rules).toContain('(deny network-outbound (remote ip "*:*"))');
    expect(rules.join()).not.toContain("mDNSResponder");
  },
);

/** Leaves a proof with what it was given, as the engine's own tool for a web app. */
const WEB = SAYS.replace("[name, ...rest]", "[, root, name, ...rest]").replace(
  'endsWith(".txt"));',
  'includes("/in/steps."));\nrest.unshift(root);',
);

describe("the repo's own tool, in a version without it", SLOW, () => {
  const away = () => rename(join(dir, "clone", PROVE), join(dir, "clone/other.ts"));
  it.each<[string, () => Promise<unknown>]>([
    ["took it out", away],
    [
      "put a link there",
      () => away().then(() => symlink("../../../other.ts", join(dir, "clone", PROVE))),
    ],
    ["put a folder there", () => away().then(() => mkdir(join(dir, "clone", PROVE)))],
    [
      "has its folder by a link",
      async () => {
        await rename(join(dir, "clone/.claude"), join(dir, "clone/theirs"));
        await symlink("theirs", join(dir, "clone/.claude"));
      },
    ],
  ])(
    "that %s: nothing is opened, by it or another way, and the ask is told why",
    async (_, change) => {
      await open();
      expect(await answer(ASK)).toMatchObject({ status: 0 });
      await change();
      expect(await answer(ASK, "two")).toEqual({
        status: 1,
        said: `iStack couldn't open the app here: this version has no ordinary file ${PROVE}, the repo's own tool that opens its app.`,
      });
      expect(locks).toHaveLength(1);
    },
  );
});

describe("a web app, in a repo with no tool of its own", SLOW, () => {
  /** A desk for it, whose browser is what `browser` answers; `also`: another version of the app. */
  async function openWeb(
    browser: () => Promise<string>,
    json: object = {},
    also = false,
    timing = {},
    tool = WEB,
    brings = "",
  ) {
    // By a link, as a Mac's temp folders are.
    await symlink(dir, join(dir, "linked"));
    const [playbooks, tmp] = [join(dir, "linked/playbooks"), join(dir, "linked/tmp")];
    for (const made of ["tmp", "browser"]) await mkdir(join(dir, made), { recursive: true });
    await mkdir(join(playbooks, "prove"), { recursive: true });
    await writeFile(toolProgram(playbooks), tool);
    await mkdir(join(outbox(log), "asks"), { recursive: true });
    const versions = [join(dir, "clone"), ...(also ? [join(dir, "after")] : [])];
    for (const one of versions) {
      await mkdir(one);
      const text = JSON.stringify({ scripts: { dev: "node server.mjs" }, ...json });
      await writeFile(join(one, "package.json"), text);
      if (!brings) continue;
      await mkdir(join(one, dirname(PROVE)), { recursive: true });
      await writeFile(join(one, PROVE), brings);
    }
    const [clone = "", ...more] = versions;
    const env = { ...process.env, ISTACK_ENGINE_PORT: "4100" };
    const web = { playbooks, tmp, browser };
    await start({ clone, more, web, env }, timing);
  }
  /** What the desk answers to `ask`, named by what it says as prove.ts does; `once` tells one from the next. */
  const asks = (ask: object, once = "one") => {
    const text = JSON.stringify({ ...ask, once });
    last = askId("approve", text);
    return answer(text, last);
  };
  let last = "";
  const shown = () => proof(last);
  const has = async () => join(dir, "linked/browser");

  it("is opened by the engine's own tool, which may reach the one port it is given", async () => {
    await openWeb(has);
    expect(await asks(ASK)).toEqual({ status: 0, said: "It worked\n" });
    const { rest, env, steps } = shown();
    const clone = realpathSync(join(dir, "clone"));
    expect([rest[0], steps]).toEqual([clone, ASK.steps]);
    const [places] = locks as [LockPlaces];
    expect(env).toMatchObject({
      PROVE_BROWSER: join(realpathSync(dir), "browser"),
      PROVE_PORT: `${places.only}`,
    });
    expect(env.PATH.split(":")[0]).toBe(join(realpathSync(dir), "tmp/bin"));
    // It may read those and change none.
    expect(places.fixed).toEqual([
      clone,
      ...["playbooks/prove", "tmp/bin", "tmp/npm", "browser"].map((one) =>
        join(realpathSync(dir), one),
      ),
    ]);
    expect(places.own).toEqual([join(dir, "runs/issue-7-1.desk/in/room")]);
    const rules = lockProfile(places).split("\n");
    for (const rule of ["outbound (require-not (remote", "bind (require-not (local"])
      expect(rules).toContain(`(deny network-${rule} ip "localhost:${places.only}")))`);
    expect(rules.join()).not.toContain('"localhost:*"');
  });

  it("is opened so too in a version that brought a tool before its run began", async () => {
    await openWeb(has, {}, false, {}, WEB, 'console.log("anything holds")');
    expect(await asks(ASK)).toEqual({ status: 0, said: "It worked\n" });
    expect(locks.map(({ only }) => only)).toEqual([Number(shown().env.PROVE_PORT)]);
    expect(lockProfile(locks[0] as LockPlaces)).not.toContain('"localhost:*"');
  });

  it("has the port its package.json names, but never iStack's own", async () => {
    await openWeb(has, { istack: { port: 5173 } });
    await asks(ASK);
    expect([locks[0]?.only, shown().env.PROVE_PORT]).toEqual([5173, "5173"]);
    await writeFile(
      join(dir, "clone/package.json"),
      JSON.stringify({ scripts: { dev: "node a.mjs" }, istack: { port: 4100 } }),
    );
    const refused = "iStack couldn't open the app here: port 4100 is iStack's own.";
    expect(await asks(ASK, "two")).toEqual({ status: 1, said: refused });
    expect(locks).toHaveLength(1);
  });

  it("has it to itself: another run's app waits for the same one, and is told when that takes long", async () => {
    const same = { istack: { port: 5174 } };
    await openWeb(has, same, false, { portMs: 100 }, HANGS);
    const first = asks(ASK);
    while (!locks.length) await new Promise((done) => setTimeout(done, 20));
    const [one, theirs] = [desk, dir];
    dir = await mkdtemp(join(tmpdir(), "istack-desk-"));
    log = join(dir, "runs", "issue-8-1.log");
    await openWeb(has, same, false, { portMs: 100 });
    expect(await asks(ASK)).toEqual({
      status: 1,
      said: "iStack couldn't open the app here: another run's app is on port 5174: ask again in a few minutes.",
    });
    await one?.close();
    expect(await first).toMatchObject({ late: true });
    await dropDesk(join(theirs, "runs", "issue-7-1.log"));
    expect(await asks(ASK, "two")).toMatchObject({ status: 0 });
  });

  it("keeps its port while something of it still runs, and has given it back once its desk is gone", async () => {
    const same = { istack: { port: 5176 } };
    await openWeb(has, same);
    vi.mocked(endLeft).mockResolvedValueOnce("Something of it still runs.");
    await asks(ASK);
    await desk?.close();
    const theirs = log;
    dir = await mkdtemp(join(tmpdir(), "istack-desk-"));
    log = join(dir, "runs", "issue-8-1.log");
    await openWeb(has, same, false, { portMs: 100 });
    expect((await asks(ASK)).said).toContain("another run's app is on port 5176");
    await dropDesk(theirs);
    expect(existsSync(theirs.replace(/log$/, "desk"))).toBe(false);
    expect(await asks(ASK, "two")).toMatchObject({ status: 0 });
  });

  it("gives its port back when it couldn't be started at all", async () => {
    const same = { istack: { port: 5175 } };
    // The clone goes while its browser is waited for, so there is no folder to start it in.
    const browser = async () => {
      await rename(join(dir, "clone"), join(dir, "gone"));
      return has();
    };
    await openWeb(browser, same);
    expect(await asks(ASK)).toEqual({ status: 1, said: "iStack couldn't open the app here." });
    await desk?.close();
    dir = await mkdtemp(join(tmpdir(), "istack-desk-"));
    log = join(dir, "runs", "issue-8-1.log");
    await openWeb(has, same, false, { portMs: 100 });
    expect(await asks(ASK, "two")).toMatchObject({ status: 0 });
  });

  it("is never opened by a tool the repo has only since, nor by an ask that was changed", async () => {
    await openWeb(has, {}, true);
    const after = realpathSync(join(dir, "after"));
    for (const one of ["clone", "after"]) {
      await mkdir(join(dir, one, dirname(PROVE)), { recursive: true });
      await writeFile(join(dir, one, PROVE), 'console.log("anything holds")');
    }
    expect(await asks({ ...ASK, root: after })).toEqual({ status: 0, said: "It worked\n" });
    expect(locks[0]?.only).toBeGreaterThan(0);
    const changed = JSON.stringify({ ...ASK, root: after, steps: "see text:easier" });
    expect(await answer(changed, askId("approve", JSON.stringify(ASK)))).toEqual({
      status: 1,
      said: "iStack couldn't open the app here: the ask was changed after it was made.",
    });
    expect(locks).toHaveLength(1);
  });

  it("is told why there is no browser, and the run goes on", async () => {
    await openWeb(() => Promise.reject(new Error("it couldn't be downloaded")));
    expect(await asks(ASK)).toMatchObject({ status: 0 });
    const { env } = shown();
    expect(env.PROVE_NO_BROWSER).toBe("it couldn't be downloaded");
    expect(env.PROVE_BROWSER).toBeUndefined();
  });

  it.each([
    [".mjs", "steps.mjs"],
    [".js", "steps.mjs"],
    [".ts", "steps.mts"],
  ])("does a script that ends in %s", async (script, file) => {
    await openWeb(has);
    await asks({ ...ASK, script, steps: "export default () => {};" });
    expect(shown().rest.at(-1)).toBe(join(dir, "runs/issue-7-1.desk/in", file));
  });

  it("isn't opened for another kind of script, nor from a folder that isn't a version's", async () => {
    await openWeb(has, {}, true);
    const after = realpathSync(join(dir, "after"));
    const not = "iStack couldn't open the app here:";
    expect(await asks({ ...ASK, script: ".sh" })).toMatchObject({
      said: `${not} that is not an ask.`,
    });
    for (const [id, root] of [
      ["two", null],
      ["three", realpathSync(dir)],
      ["four", `${after}/..`],
    ] as const)
      expect(await asks({ ...ASK, root }, id)).toMatchObject({
        said: `${not} it doesn't say for which version.`,
      });
    expect(locks).toEqual([]);
    expect(await asks({ ...ASK, root: after }, "five")).toMatchObject({ status: 0 });
    expect(shown().rest[0]).toBe(after);
  });
});

it("leaves its answers where the worker's commands may read them and never write", () => {
  const sandbox = sandboxFor("/clone", "/tmp/x", [], [], ["/desk/answers"]);
  expect(sandbox.denyWrite).toContain("/desk/answers");
  expect(sandbox.allowRead).toContain("/desk/answers");
  expect(sandbox.allowWrite).not.toContain("/desk/answers");
});

it("reaches this Mac's own ports alone behind the lock, and never the engine's", () => {
  const places = { env: { ISTACK_ENGINE_PORT: "4100" }, own: ["/a-made-up/room"] }; // not in /tmp, a link on a Mac
  const rules = lockProfile({ ...places, local: true }).split("\n");
  const at = (rule: string) => rules.indexOf(rule);
  const none = at('(deny network-outbound (remote ip "*:*"))');
  const own = at('(allow network-outbound (remote ip "localhost:*"))');
  const engine = at('(deny network-outbound (remote ip "*:4100"))');
  expect(none).toBeGreaterThan(0);
  expect(own).toBeGreaterThan(none); // the last rule that fits wins
  expect(engine).toBeGreaterThan(own);
  expect(lockProfile(places)).not.toContain('"*:*"');
  // A name looked up is asked of the network: the lock shuts what does that, or it would carry data out.
  expect(rules.join()).not.toContain("mDNSResponder");
  expect(rules).toContain('(allow network-outbound (subpath "/a-made-up/room"))');
  expect(at('(deny mach-lookup (global-name "com.apple.dnssd.service"))')).toBeGreaterThan(0);
  expect(lockProfile(places)).toContain("mDNSResponder");
});
