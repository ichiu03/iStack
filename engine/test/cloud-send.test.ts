// The step that sends a cloud run's work while its agent works (cloud-send.ts), run whole, with the pretend
// upload in place of GitHub's: what goes up when, under which name, and how it ends.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { savedNames, sendNowFile } from "../src/conductor/cloud-names.ts";

const root = join(import.meta.dirname, "..", "..");
const LONG = { timeout: 60_000 };
const wait = { timeout: 15_000, interval: 20 };
const [A, B] = savedNames(1) as [string, string];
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

/** The step at work; `program` is the upload's. */
function step(
  { every, soon }: { every: number; soon: number },
  program = join(root, "test-support", "pretend-upload.ts"),
) {
  const at = join(dir, "_actions", "pretend", "dist", "upload");
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, "index.js"), `import(${JSON.stringify(program)});\n`);
  const script = join(root, "engine", "src", "conductor", "cloud-send.ts");
  const child = spawn(process.execPath, [script], {
    env: {
      ...{ PATH: process.env.PATH, INPUT_ATTEMPT: "1", RUNNER_WORKSPACE: join(dir, "repo") },
      ...{
        INPUT_FOLDER: join(dir, "out"),
        INPUT_UPLOADER: "pretend",
        PRETEND_UPLOADS: join(dir, "up"),
      },
      ...{ INPUT_EVERY: `${every}`, INPUT_SOON: `${soon}`, ACTIONS_RUNTIME_TOKEN: "TOKEN-1234" },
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
    const { stop, printed } = step({ every: 0, soon: 0 });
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

  it("has the same name again after an upload that failed, not the last good one's", async () => {
    // Fails once, having taken the old one away.
    const program = join(dir, "fails-once.ts");
    const real = JSON.stringify(join(root, "test-support", "pretend-upload.ts"));
    const failed = JSON.stringify(join(dir, "failed"));
    writeFileSync(
      program,
      `import { existsSync, writeFileSync } from "node:fs";
      if (process.env.INPUT_NAME === ${JSON.stringify(B)} && !existsSync(${failed})) {
        writeFileSync(${failed}, "");
        process.exit(1);
      }
      await import(${real});\n`,
    );
    const { printed } = step({ every: 0, soon: 0 }, program);
    await save("SAVE-1");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1" });
    await save("SAVE-2");
    await expect.poll(there, { timeout: 30_000 }).toEqual({ [A]: "SAVE-1", [B]: "SAVE-2" });
    expect(existsSync(join(dir, "failed"))).toBe(true);
    expect(printed()).toContain("couldn't be sent");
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
    const { printed } = step({ every: 0, soon: 0 });
    await save("SAVE-1");
    await expect.poll(there, wait).toEqual({ [A]: "SAVE-1" });
    writeFileSync(sendNowFile(join(dir, "out")), "1");
    await sleep(1_500);
    expect(there()).toEqual({ [A]: "SAVE-1" });
    expect(printed().match(/Sent/g)).toHaveLength(1);
  });

  it("waits for the first save, and ends at once when the job is over before it", async () => {
    const { stop, printed } = step({ every: 0, soon: 0 });
    await expect.poll(printed, wait).toContain("Sends the work");
    rmSync(join(dir, "out", "cloud-run-1.sealed"), { force: true });
    const from = performance.now();
    expect(await stop()).toBe(0);
    expect(performance.now() - from).toBeLessThan(5_000);
    expect(there()).toEqual({});
  });
});
