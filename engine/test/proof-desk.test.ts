// The engine opening the app for a worker on a Mac (proof-desk.ts): what it runs, with what, and what
// comes back. The worker's prove.ts here is a stand-in that says what it was given; the real one is asked
// for in e2e/prove.spec.ts, and the lock is proven on a Mac (test-support/shown/mac-proof.ts).
import { existsSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { outbox } from "../src/conductor/claude-worker.ts";
import { PROVE } from "../src/conductor/evidence.ts";
import { answersDir, Desk, dropDesk } from "../src/conductor/proof-desk.ts";
import { lockProfile } from "../src/try/lock.ts";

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

let dir: string;
let log: string;
let desk: Desk | undefined;
const said: string[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-desk-"));
  log = join(dir, "runs", "issue-7-1.log");
  said.length = 0;
});
afterEach(async () => {
  await desk?.close();
  await dropDesk(log);
});

/** A desk for a worker whose prove.ts is `script`. */
async function open(script = SAYS, timing = {}): Promise<void> {
  const clone = join(dir, "clone");
  await mkdir(join(clone, dirname(PROVE)), { recursive: true });
  await writeFile(join(clone, PROVE), script);
  await mkdir(join(outbox(log), "asks"), { recursive: true });
  const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, GH_TOKEN: TOKEN };
  desk = new Desk(
    { log, clone, session: "s", env, say: (line) => said.push(line) },
    { lookMs: 20, ...timing },
  );
  await desk.open();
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
  await expect.poll(() => existsSync(file), { timeout: 10_000 }).toBe(true);
  return JSON.parse(readFileSync(file, "utf8")) as { status: number; said: string };
}
const proof = (id = "one") =>
  JSON.parse(readFileSync(join(answersDir(log), id, "proof.json"), "utf8"));

describe("the app opened for a worker", () => {
  it("is its own prove.ts with its steps, whose proof and words it can read", async () => {
    await open();
    expect(await answer(ASK)).toEqual({ status: 0, said: "It worked\n" });
    expect(proof()).toMatchObject({ steps: ASK.steps, cwd: realpathSync(join(dir, "clone")) });
    const more = { ...ASK, name: "fails", at: "a".repeat(40), look: "kitchen" };
    expect(await answer(more, "two")).toMatchObject({ status: 1 });
    expect(proof("two").rest).toEqual(["--at", "a".repeat(40), expect.any(String), "kitchen"]);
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
    expect([status, said]).toEqual([1, "iStack couldn't open the app here."]);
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

  const isAlive = (pid: number) => {
    try {
      return !/ \(deleted\)$/.test(readlinkSync(`/proc/${pid}/exe`));
    } catch {
      return false;
    }
  };
  const pids = join("runs", "issue-7-1.desk", "in", "room", "evidence", "pids");
  const started = () => readFileSync(join(dir, pids), "utf8").split(" ").map(Number);

  it.runIf(process.platform === "linux")(
    "is closed past its time, with whatever it started, and the next ask is still answered",
    async () => {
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
    },
  );

  it.runIf(process.platform === "linux")("is closed with its run, and all of it goes", async () => {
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

it("reaches this Mac's own ports alone behind the lock, and never the engine's", () => {
  const places = { env: { ISTACK_ENGINE_PORT: "4100" }, own: ["/tmp/room"] };
  const rules = lockProfile({ ...places, local: true }).split("\n");
  const at = (rule: string) => rules.indexOf(rule);
  const none = at('(deny network-outbound (remote ip "*:*"))');
  const own = at('(allow network-outbound (remote ip "localhost:*"))');
  const engine = at('(deny network-outbound (remote ip "*:4100"))');
  expect(none).toBeGreaterThan(0);
  expect(own).toBeGreaterThan(none); // the last rule that fits wins
  expect(engine).toBeGreaterThan(own);
  expect(lockProfile(places)).not.toContain('"*:*"');
});
