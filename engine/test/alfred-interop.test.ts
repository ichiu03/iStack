// The app's toggle and Alfred's voice-mode.sh must agree on the same file and line, and each
// must keep the other's lines.
import { execFile, execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { EFFORTS } from "../src/api.ts";
import {
  readAgentChoices,
  readEffort,
  readVoice,
  writeAgent,
  writeEffort,
  writeVoice,
} from "../src/settings.ts";

const alfredDir = resolve(import.meta.dirname, "../../.claude/skills/alfred");
const script = resolve(alfredDir, "voice-mode.sh");
const alfred = (file: string, ...args: string[]) =>
  execFileSync("bash", [script, ...args], { env: { ...process.env, ISTACK_SETTINGS: file } })
    .toString()
    .trim();

const alfredAsync = (file: string, ...args: string[]) =>
  promisify(execFile)("bash", [script, ...args], {
    env: { ...process.env, ISTACK_SETTINGS: file },
  });

it("Alfred reads what the engine writes, and the engine reads what Alfred writes", async () => {
  const file = await tempSettingsFile();
  await writeVoice(file, "on");
  expect(alfred(file)).toBe("on");
  alfred(file, "off");
  expect(await readVoice(file)).toBe("off");
});

it("the engine's agent and effort writes keep the voice line and unknown lines", async () => {
  const file = await tempSettingsFile();
  alfred(file, "on");
  await writeFile(file, `future.key=1\n${await readFile(file, "utf8")}`);
  await writeAgent(file, "codex", false);
  await writeEffort(file, "high");
  expect(alfred(file)).toBe("on");
  expect(await readFile(file, "utf8")).toBe(
    "future.key=1\nvoice=on\nagent.codex=off\neffort=high\n",
  );
});

it("voice-mode.sh on|off keeps the engine's agent and effort lines", async () => {
  const file = await tempSettingsFile();
  await writeAgent(file, "devin", true);
  await writeEffort(file, "low");
  alfred(file, "off");
  alfred(file, "on");
  expect(await readAgentChoices(file)).toEqual({ devin: true });
  expect(await readEffort(file)).toBe("low");
  expect(await readVoice(file)).toBe("on");
});

// The whole shell suite: about 45 runs of voice-mode.sh, each several processes. 1.0 s alone once
// its lock tests stopped waiting in real time, but 2.8-3.5 s with other agents' tests running
// (load average 50-110 on 8 cores), so it gets 20 s rather than Vitest's 5 s.
it("Alfred's own voice-mode tests pass, including against a file with the new keys", () => {
  const out = execFileSync("bash", [resolve(alfredDir, "test-voice-mode.sh")]).toString();
  expect(out).not.toContain("FAIL");
  expect(out).toContain("PASS on keeps the app's agent and effort lines and unknown lines");
}, 20_000);

// PR #12's review lost 52 lines in 400 trials of this race before the two writers shared a lock.
it("voice-mode.sh and the engine writing at almost the same moment keep both lines", async () => {
  const lost: string[] = [];
  for (let trial = 0; trial < 150; trial++) {
    const file = await tempSettingsFile();
    const voice = trial % 2 ? "on" : "off";
    const effort = EFFORTS[trial % EFFORTS.length] ?? "medium";
    const alfredWrite = alfredAsync(file, voice);
    await sleep(trial % 30); // a 0-29 ms head start for the script
    await writeEffort(file, effort);
    await alfredWrite;
    const text = await readFile(file, "utf8");
    if (
      text !== `voice=${voice}\neffort=${effort}\n` &&
      text !== `effort=${effort}\nvoice=${voice}\n`
    )
      lost.push(`trial ${trial}: ${JSON.stringify(text)}`);
  }
  expect(lost).toEqual([]);
}, 60_000);
