// The step that sends a cloud run's work while its agent works (cloud-send.ts), run whole, with the pretend
// upload in place of GitHub's: what goes up when, under which name, and how it ends.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SEND_SECONDS, savedName, sendNowFile } from "../src/conductor/cloud-names.ts";

const root = join(import.meta.dirname, "..", "..");
const LONG = { timeout: 60_000 };
const wait = { timeout: 15_000, interval: 20 };
const [A, B, C] = [1, 2, 3].map((n) => savedName(1, n)) as [string, string, string];
let dir: string;
let ending: (() => Promise<unknown>)[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-send-"));
  for (const name of ["out", "up"]) mkdirSync(join(dir, name));
});
afterEach(async () => {
  for (const end of ending) await end();
  ending = [];
  await rm(dir, { recursive: true, force: true });
});

/** The job's sealed file, put in its place as the job does. */
async function save(text: string): Promise<void> {
  await writeFile(join(dir, "new"), text);
  await rename(join(dir, "new"), join(dir, "out", "cloud-run-1.sealed"));
}

/** What is on GitHub: the text of each by its name. */
const there = () =>
  Object.fromEntries(
    readdirSync(join(dir, "up"))
      .filter((name) => !name.startsWith("."))
      .map((name) => [
        name.slice(name.indexOf("-") + 1),
        readFileSync(join(dir, "up", name), "utf8"),
      ]),
  );

/** The step at work, with these seconds: it waits for nothing but what a test asks for. */
function step(seconds: Partial<typeof SEND_SECONDS> = {}, vars: NodeJS.ProcessEnv = {}) {
  const program = join(root, "test-support", "pretend-upload.ts");
  const at = join(dir, "_actions", "pretend", "dist", "upload");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "index.js"), `import(${JSON.stringify(program)});\n`);
  const script = join(root, "engine", "src", "conductor", "cloud-send.ts");
  const all = { every: 0, soon: 0, again: 0, later: 0, limit: 600, ...seconds };
  const child = spawn(process.execPath, [script], {
    env: {
      ...{ PATH: process.env.PATH, INPUT_ATTEMPT: "1", RUNNER_WORKSPACE: join(dir, "repo") },
      ...{ INPUT_FOLDER: join(dir, "out"), INPUT_UPLOADER: "pretend" },
      ...{ PRETEND_UPLOADS: join(dir, "up"), ACTIONS_RUNTIME_TOKEN: "TOKEN-1234" },
      ...vars,
      ...Object.fromEntries(
        Object.entries(all).map(([k, v]) => [`INPUT_${k.toUpperCase()}`, `${v}`]),
      ),
    },
  });
  let printed = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      printed += chunk;
    });
  const ended = new Promise<number | null>((resolve) => child.once("close", resolve));
  const stop = () => {
    child.kill("SIGINT");
    return ended;
  };
  ending.push(stop);
  return { stop, printed: () => printed };
}

describe("the work of a cloud run, sent on the way", LONG, () => {
  it("goes up under two names in turn, so the one before is there until the next is whole", async () => {
    const { stop, printed } = step();
    await save("SAVE-1");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1" });
    await save("SAVE-2");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1", [B]: "SAVE-2" });
    writeFileSync(join(dir, "upload-stuck"), "");
    await save("SAVE-3");
    await expect.poll(() => existsSync(join(dir, "upload-stuck-now")), wait).toBe(true);
    expect(there()).toEqual({ [B]: "SAVE-2" });
    const from = performance.now();
    expect(await stop()).toBe(0);
    expect(performance.now() - from).toBeLessThan(9_000); // GitHub kills it after 10 s
    expect(there()).toEqual({ [B]: "SAVE-2" });
    expect(printed()).not.toMatch(/SAVE|TOKEN/);
  });

  it("goes on by a new name after an upload that failed, and leaves the last good one", async () => {
    const { printed } = step();
    await save("SAVE-1");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1" });
    writeFileSync(join(dir, "upload-fails"), "");
    await save("SAVE-2");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1", [C]: "SAVE-2" });
    expect(printed()).toContain("couldn't be sent");
    await save("SAVE-3");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-3", [C]: "SAVE-2" });
    await save("SAVE-4");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-3", [C]: "SAVE-4" });
  });

  it("gives up an upload that hangs, and the next one goes up", async () => {
    writeFileSync(join(dir, "upload-stuck"), "");
    step({ limit: 1 });
    await save("SAVE-1");
    await expect.poll(() => existsSync(join(dir, "upload-stuck-now")), wait).toBe(true);
    rmSync(join(dir, "upload-stuck"));
    await expect.poll(there, wait).toEqual({ [C]: "SAVE-1" });
  });

  it("waits longer once uploads fail one after another, and no longer after one that went well", async () => {
    const { printed } = step({ later: 6 });
    const failures = () => printed().match(/couldn't/g)?.length ?? 0;
    const failsNext = () => writeFileSync(join(dir, "upload-fails"), "");
    /** How long after that many failures in all this save is up. */
    const waited = async (all: number, text: string) => {
      await expect.poll(failures, wait).toBe(all);
      const from = performance.now();
      await expect.poll(() => Object.values(there()), wait).toContain(text);
      return performance.now() - from;
    };
    for (const n of [1, 2]) {
      failsNext();
      await save(`SAVE-${n}`);
      expect(await waited(n, `SAVE-${n}`)).toBeLessThan(5_000);
    }
    failsNext();
    await save("SAVE-3");
    await expect.poll(failures, wait).toBe(3);
    failsNext();
    expect(await waited(4, "SAVE-3")).toBeGreaterThan(5_000);
  });

  it("starts no upload when the job is over while it copies the file", async () => {
    // Each copy waits until the file `copy` is there, and says that it does.
    const slow = join(dir, "slow-copy.mjs");
    const [copying, copy] = [join(dir, "copying"), join(dir, "copy")].map((at) =>
      JSON.stringify(at),
    );
    writeFileSync(
      slow,
      `import { existsSync, writeFileSync } from "node:fs";
      import fs from "node:fs/promises";
      import { syncBuiltinESMExports } from "node:module";
      const { copyFile } = fs;
      fs.copyFile = async (...args) => {
        writeFileSync(${copying}, "");
        while (!existsSync(${copy})) await new Promise((resolve) => setTimeout(resolve, 20));
        return copyFile(...args);
      };
      syncBuiltinESMExports();\n`,
    );
    const { stop } = step({}, { NODE_OPTIONS: `--import=${slow}` });
    await save("SAVE-1");
    await expect.poll(() => existsSync(join(dir, "copying")), wait).toBe(true);
    const ended = stop();
    await sleep(200); // it hears of the stop
    writeFileSync(join(dir, "copy"), "");
    expect(await ended).toBe(0);
    expect(readdirSync(join(dir, "up"))).toEqual([]);
  });

  it("goes up sooner when the job says that a small pull request is in it", async () => {
    step({ every: 600, soon: 1 });
    await save("SAVE-1");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1" });
    await save("SAVE-2");
    await sleep(2_500);
    expect(there()).toEqual({ [A]: "SAVE-1" });
    writeFileSync(sendNowFile(join(dir, "out")), "2");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1", [B]: "SAVE-2" });
  });

  it("doesn't go up again while nothing is new", async () => {
    const { printed } = step();
    await save("SAVE-1");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1" });
    writeFileSync(sendNowFile(join(dir, "out")), "1");
    await sleep(1_500);
    expect(there()).toEqual({ [A]: "SAVE-1" });
    expect(printed().match(/Sent/g)).toHaveLength(1);
  });

  it("waits for the first save, and ends at once when the job is over before it", async () => {
    const { stop, printed } = step();
    await expect.poll(printed, wait).toContain("Sends the work");
    rmSync(join(dir, "out", "cloud-run-1.sealed"), { force: true });
    const from = performance.now();
    expect(await stop()).toBe(0);
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(there()).toEqual({});
  });
});

describe("what a machine that is lost takes along", () => {
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  const { every, limit, again, later } = SEND_SECONDS;
  /** The job saves every 5 s, and the step looks twice a second. */
  const seen = 6;

  it("is what docs/architecture.md says, with one upload that failed and with two in a row", () => {
    const one = every + limit + again + limit + seen;
    const two = one + later + limit;
    const [, six, eight] =
      /With one\s+failure (\d+) minutes at most are lost, with two in a row (\d+)\./.exec(
        read("docs/architecture.md"),
      ) ?? [];
    expect([Math.ceil(one / 60), Math.ceil(two / 60)]).toEqual([Number(six), Number(eight)]);
    expect(Number(six)).toBe(6);
  });

  it("is the same by the step's own defaults", () => {
    const yaml = read(".github/actions/send-saves/action.yml");
    const said = Object.keys(SEND_SECONDS).map((name) => {
      const its = new RegExp(
        `^  ${name}:\\n    description: .*\\n    default: "(\\d+)"$`,
        "m",
      ).exec(yaml);
      return [name, Number(its?.[1])];
    });
    expect(Object.fromEntries(said)).toEqual(SEND_SECONDS);
  });

  it("isn't more for a ticket's run, which sets none of them", () => {
    const [real = ""] = read(".github/workflows/cloud-run.yml").split("  sends-saves:");
    expect(real).toContain("send-saves");
    expect(real).not.toMatch(/^[ #]+(?:every|soon|limit|again|later):/m);
  });
});
