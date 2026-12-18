// The settings lock must exclude writers whatever `mkdir` the system has. uutils coreutils 0.10
// (the `mkdir` on CI's Ubuntu image) checks whether the folder exists, then creates it, and
// reports success when the create fails because the folder is there by then. So when the engine
// took the lock between those two steps, voice-mode.sh went ahead too and its swap-in dropped the
// engine's line (CI run 50229604676, trial 113). The fake `mkdir` here takes that branch every
// time, which forces the losing interleaving instead of waiting for it.
import { execFile, execFileSync } from "node:child_process";
import { access, chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { withLock, writeEffort } from "../src/settings.ts";

const script = resolve(import.meta.dirname, "../../.claude/skills/alfred/voice-mode.sh");
const which = (name: string) =>
  execFileSync("bash", ["-c", `command -v ${name}`])
    .toString()
    .trim();

/** A folder of fakes to put first on voice-mode.sh's PATH. */
async function fakeBin(): Promise<string> {
  const bin = await mkdtemp(join(tmpdir(), "istack-test-bin-"));
  const fakes = {
    // uutils' mkdir when the folder appears between its check and its create: success.
    mkdir: `"${which("mkdir")}" "$@" 2>/dev/null || [ -d "\${@: -1}" ]`,
    // The writer's pause between tries: note that it is waiting, then pause as usual.
    sleep: `touch "${bin}/waited"; exec "${which("sleep")}" "$@"`,
    // With PAUSE_IN_LOCK=1, holds the script inside its lock, before it reads the file, until
    // the test creates <bin>/go.
    mktemp: [
      `if [ -n "\${PAUSE_IN_LOCK:-}" ]; then touch "${bin}/locked"`,
      `  until [ -e "${bin}/go" ]; do "${which("sleep")}" 0.01; done; fi`,
      `exec "${which("mktemp")}" "$@"`,
    ].join("\n"),
  };
  for (const [name, body] of Object.entries(fakes)) {
    await writeFile(join(bin, name), `#!/usr/bin/env bash\n${body}\n`);
    await chmod(join(bin, name), 0o755);
  }
  return bin;
}

const voiceMode = (file: string, bin: string, voice: string, extra: Record<string, string> = {}) =>
  promisify(execFile)("bash", [script, voice], {
    env: { ...process.env, ...extra, ISTACK_SETTINGS: file, PATH: `${bin}:${process.env.PATH}` },
  });

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

// Each test runs a few bash processes, each several more through the fakes: 0.8-2.0 s apiece at a
// load average of 178 on 8 cores, past Vitest's 5 s at 350, so they get 20 s like the interop
// suite's heavy tests.
const timeout = 20_000;

// Polls for an event the script reports; correctness doesn't hang on how long it takes.
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  while (!(await done())) await sleep(5);
}

it(
  "voice-mode.sh waits while the engine holds the lock, even with a mkdir that never refuses",
  async () => {
    const file = await tempSettingsFile();
    const bin = await fakeBin();
    await writeEffort(file, "high");
    let alfred: Promise<unknown> = Promise.resolve();
    let duringLock = "";
    await withLock(file, async () => {
      let exited = false;
      alfred = voiceMode(file, bin, "on").finally(() => {
        exited = true;
      });
      // Until the script either waits for the lock or finishes without it.
      await until(async () => exited || (await exists(join(bin, "waited"))));
      duringLock = await readFile(file, "utf8");
    });
    await alfred;
    expect(duringLock).toBe("effort=high\n"); // nothing written while the engine held the lock
    expect(await readFile(file, "utf8")).toBe("effort=high\nvoice=on\n");
  },
  timeout,
);

it(
  "a second voice-mode.sh waits while the first holds the lock, even with that mkdir",
  async () => {
    const file = await tempSettingsFile();
    const bin = await fakeBin();
    const first = voiceMode(file, bin, "on", { PAUSE_IN_LOCK: "1" });
    await until(() => exists(join(bin, "locked")));
    let exited = false;
    const second = voiceMode(file, bin, "off").finally(() => {
      exited = true;
    });
    await until(async () => exited || (await exists(join(bin, "waited"))));
    const writtenWhileHeld = await exists(file);
    await writeFile(join(bin, "go"), "");
    await Promise.all([first, second]);
    expect(writtenWhileHeld).toBe(false);
    expect(await readFile(file, "utf8")).toBe("voice=off\n"); // the second went after the first
  },
  timeout,
);

it(
  "the engine waits while voice-mode.sh holds the lock",
  async () => {
    const file = await tempSettingsFile();
    const bin = await fakeBin();
    const alfred = voiceMode(file, bin, "on", { PAUSE_IN_LOCK: "1" });
    await until(() => exists(join(bin, "locked")));
    let engineDone = false;
    const engine = writeEffort(file, "high").then(() => {
      engineDone = true;
    });
    // No event marks the engine waiting, so this gives a broken lock time to show itself; the
    // passing case doesn't depend on it.
    await sleep(100);
    const beforeGo = { engineDone, written: await exists(file) };
    await writeFile(join(bin, "go"), "");
    await Promise.all([alfred, engine]);
    expect(beforeGo).toEqual({ engineDone: false, written: false });
    expect(await readFile(file, "utf8")).toBe("voice=on\neffort=high\n");
  },
  timeout,
);
