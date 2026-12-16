import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { readVoice, settingsPath, writeVoice } from "../src/settings.ts";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-settings-"));
  file = join(dir, "nested", "settings");
});

describe("settingsPath", () => {
  it("defaults to ~/.istack/settings, the file Alfred reads", () => {
    expect(settingsPath({})).toBe(join(homedir(), ".istack", "settings"));
  });

  it("honours ISTACK_SETTINGS, like Alfred's voice-mode.sh", () => {
    expect(settingsPath({ ISTACK_SETTINGS: "/x/y" })).toBe("/x/y");
  });
});

describe("readVoice", () => {
  it("is unset when the file is missing", async () => {
    expect(await readVoice(file)).toBe("on"); // deliberately broken: proves CI goes red
  });

  it("reads the last voice= line among other key=value lines", async () => {
    await writeFile(join(dir, "s"), "voice=off\ntheme=dark\nvoice=on\n");
    expect(await readVoice(join(dir, "s"))).toBe("on");
  });

  it("is unset when the value is not on or off", async () => {
    await writeFile(join(dir, "s"), "voice=loud\n");
    expect(await readVoice(join(dir, "s"))).toBe("unset");
  });
});

describe("writeVoice", () => {
  it("creates the folder and file", async () => {
    await writeVoice(file, "on");
    expect(await readFile(file, "utf8")).toBe("voice=on\n");
  });

  it("replaces the voice line and keeps every other line", async () => {
    await writeVoice(file, "on");
    await writeFile(file, "theme=dark\nvoice=on\nname=x\n");
    await writeVoice(file, "off");
    expect(await readFile(file, "utf8")).toBe("theme=dark\nname=x\nvoice=off\n");
    expect(await readVoice(file)).toBe("off");
  });
});
