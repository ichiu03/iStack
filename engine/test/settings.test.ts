import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { engineLogPath, settingsPath } from "../src/api.ts";
import { readVoice, writeVoice } from "../src/settings.ts";

let file: string;
beforeEach(async () => {
  file = await tempSettingsFile();
});

describe("settingsPath", () => {
  it("defaults to ~/.istack/settings, the file Alfred reads", () => {
    expect(settingsPath({})).toBe(join(homedir(), ".istack", "settings"));
  });

  it("honours ISTACK_SETTINGS, like Alfred's voice-mode.sh", () => {
    expect(settingsPath({ ISTACK_SETTINGS: "/x/y" })).toBe("/x/y");
  });

  it("puts the engine log next to the settings file", () => {
    expect(engineLogPath({ ISTACK_SETTINGS: "/x/y" })).toBe("/x/engine.log");
  });
});

describe("readVoice", () => {
  it("is unset when the file is missing", async () => {
    expect(await readVoice(file)).toBe("unset");
  });

  it("reads the last voice= line among other key=value lines", async () => {
    await writeFile(file, "voice=off\ntheme=dark\nvoice=on\n");
    expect(await readVoice(file)).toBe("on");
  });

  it("is unset when the value is not on or off", async () => {
    await writeFile(file, "voice=loud\n");
    expect(await readVoice(file)).toBe("unset");
  });
});

describe("writeVoice", () => {
  it("creates the folder and file", async () => {
    const nested = join(file, "..", "nested", "settings");
    await writeVoice(nested, "on");
    expect(await readFile(nested, "utf8")).toBe("voice=on\n");
  });

  it("replaces the voice line and keeps every other line", async () => {
    await writeFile(file, "theme=dark\nvoice=on\nname=x\n");
    await writeVoice(file, "off");
    expect(await readFile(file, "utf8")).toBe("theme=dark\nname=x\nvoice=off\n");
    expect(await readVoice(file)).toBe("off");
  });

  it("keeps blank lines, as Alfred's script does", async () => {
    await writeFile(file, "theme=dark\n\nname=x\nvoice=on\n");
    await writeVoice(file, "off");
    expect(await readFile(file, "utf8")).toBe("theme=dark\n\nname=x\nvoice=off\n");
  });

  it("survives many writes at once and leaves one valid voice line", async () => {
    const writes = Array.from({ length: 20 }, (_, i) => writeVoice(file, i % 2 ? "on" : "off"));
    await expect(Promise.all(writes)).resolves.toBeDefined();
    expect(await readFile(file, "utf8")).toMatch(/^voice=(on|off)\n$/);
  });
});
