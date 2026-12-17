// The app's toggle and Alfred's voice-mode.sh must agree on the same file and line, and each
// must keep the other's lines.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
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

it("Alfred's own voice-mode tests pass, including against a file with the new keys", () => {
  const out = execFileSync("bash", [resolve(alfredDir, "test-voice-mode.sh")]).toString();
  expect(out).not.toContain("FAIL");
  expect(out).toContain("PASS on keeps the app's agent and effort lines and unknown lines");
});
