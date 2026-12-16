// The app's toggle and Alfred's voice-mode.sh must agree on the same file and line.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { readVoice, writeVoice } from "../src/settings.ts";

const script = resolve(import.meta.dirname, "../../.claude/skills/alfred/voice-mode.sh");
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
