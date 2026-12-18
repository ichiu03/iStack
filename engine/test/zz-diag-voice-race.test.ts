// TEMPORARY diagnostic for the voice-mode.sh/engine race on Linux CI. Not to be merged.
import { execFile, execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";

const log: string[] = [];
const now = () => (performance.timeOrigin + performance.now()).toFixed(3);
vi.mock("node:fs/promises", async (orig) => {
  const real = (await orig()) as typeof import("node:fs/promises");
  const wrap =
    (name: string, fn: (...a: never[]) => Promise<unknown>) =>
    async (...a: never[]) => {
      const t0 = now();
      try {
        const r = await fn(...a);
        const extra =
          name === "stat" ? ` mtimeMs=${(r as { mtimeMs: number }).mtimeMs} now=${Date.now()}` : "";
        log.push(`node ${t0}-${now()} ${name}(${String(a[0]).slice(-40)}) ok${extra}`);
        return r;
      } catch (e) {
        log.push(
          `node ${t0}-${now()} ${name}(${String(a[0]).slice(-40)}) ${(e as { code?: string }).code}`,
        );
        throw e;
      }
    };
  return {
    ...real,
    mkdir: wrap("mkdir", real.mkdir as never),
    rmdir: wrap("rmdir", real.rmdir as never),
    rename: wrap("rename", real.rename as never),
    stat: wrap("stat", real.stat as never),
    readFile: wrap("readFile", real.readFile as never),
    writeFile: wrap("writeFile", real.writeFile as never),
  };
});

const { writeEffort } = await import("../src/settings.ts");
const { tempSettingsFile } = await import("../../test-support/helpers.ts");
const script = resolve(import.meta.dirname, "../../.claude/skills/alfred/voice-mode.sh");

it("diag: env", () => {
  const sh = (c: string) => {
    try {
      return execFileSync("bash", ["-c", c]).toString().trim();
    } catch (e) {
      return String(e);
    }
  };
  console.log(
    [
      sh("uname -a"),
      sh("bash --version | head -1"),
      sh("stat --version | head -1"),
      sh("cat /sys/devices/system/clocksource/clocksource0/current_clocksource"),
      sh("df -T /tmp | tail -1"),
      sh("nproc; cat /proc/loadavg"),
      process.version,
    ].join("\n"),
  );
});

async function loop(worker: number, trials: number, failures: string[]) {
  for (let trial = 0; trial < trials; trial++) {
    const file = await tempSettingsFile();
    const voice = trial % 2 ? "on" : "off";
    log.length = 0;
    const alfredWrite = promisify(execFile)("bash", ["-x", script, voice], {
      env: { ...process.env, ISTACK_SETTINGS: file, PS4: "+ sh $EPOCHREALTIME " },
    });
    await sleep(trial % 30);
    const t0 = now();
    await writeEffort(file, "high");
    const t1 = now();
    const { stderr } = await alfredWrite;
    const text = await readFile(file, "utf8");
    if (text !== `voice=${voice}\neffort=high\n` && text !== `effort=high\nvoice=${voice}\n`) {
      failures.push(
        [
          `worker ${worker} trial ${trial}: ${JSON.stringify(text)} engine ${t0}-${t1}`,
          ...log,
          stderr,
        ].join("\n"),
      );
    }
  }
}

it("diag: the race, many times, four at once", async () => {
  const failures: string[] = [];
  const started = Date.now();
  // Separate loops share one `log`, so run them one after another to keep logs clean, plus a
  // plain CPU hog alongside to add load.
  const hogs = [0, 1, 2].map(() =>
    promisify(execFile)("bash", [
      "-c",
      "end=$((SECONDS+400)); while [ $SECONDS -lt $end ]; do :; done",
    ]),
  );
  await loop(0, 4000, failures);
  console.log(`diag: ${failures.length} lost in 4000 trials, ${Date.now() - started} ms`);
  for (const f of failures.slice(0, 5)) console.log(f);
  void hogs;
  expect(failures).toEqual([]);
}, 600_000);
