import { access, mkdir, readFile, rm, rmdir, utimes, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeEach, describe, expect, it } from "vitest";
import { tempSettingsFile } from "../../test-support/helpers.ts";
import { engineLogPath, settingsPath } from "../src/api.ts";
import {
  lockTimings,
  readAgentChoices,
  readEffort,
  readVoice,
  writeAgent,
  writeEffort,
  writeVoice,
} from "../src/settings.ts";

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

describe("effort", () => {
  it("is medium when the file or the line is missing, or holds a value above high", async () => {
    expect(await readEffort(file)).toBe("medium");
    await writeFile(file, "voice=on\neffort=max\n");
    expect(await readEffort(file)).toBe("medium");
  });

  it("writes effort=, keeping every other line, blank ones too", async () => {
    await writeFile(file, "voice=on\n\nagent.codex=off\neffort=low\n");
    await writeEffort(file, "high");
    expect(await readFile(file, "utf8")).toBe("voice=on\n\nagent.codex=off\neffort=high\n");
    expect(await readEffort(file)).toBe("high");
  });
});

describe("agent choices", () => {
  it("reads agent.<name>=on|off lines, the last one per agent, skipping other values", async () => {
    await writeFile(file, "agent.codex=on\nagent.devin=maybe\nvoice=on\nagent.codex=off\n");
    expect(await readAgentChoices(file)).toEqual({ codex: false });
  });

  it("writes one agent's line, keeping every other line", async () => {
    await writeFile(file, "voice=off\nagent.devin=on\n");
    await writeAgent(file, "codex", false);
    expect(await readFile(file, "utf8")).toBe("voice=off\nagent.devin=on\nagent.codex=off\n");
    expect(await readAgentChoices(file)).toEqual({ devin: true, codex: false });
  });

  it("keeps every key when different keys are written at once", async () => {
    await Promise.all([
      writeVoice(file, "on"),
      writeEffort(file, "low"),
      writeAgent(file, "codex", false),
      writeAgent(file, "devin", true),
    ]);
    expect((await readFile(file, "utf8")).split("\n").sort()).toEqual(
      ["", "agent.codex=off", "agent.devin=on", "effort=low", "voice=on"].sort(),
    );
  });
});

describe("the lock shared with voice-mode.sh", () => {
  const lock = () => `${file}.lock`;
  const makeStale = async (path: string) => {
    const old = (Date.now() - lockTimings.staleMs - 1_000) / 1000;
    await utimes(path, old, old);
  };

  it("waits while another writer holds the lock, then writes and releases it", async () => {
    await mkdir(lock());
    const write = writeVoice(file, "on");
    await sleep(100);
    await expect(readFile(file, "utf8")).rejects.toThrow(); // still waiting
    await rmdir(lock());
    await write;
    expect(await readFile(file, "utf8")).toBe("voice=on\n");
    await expect(access(lock())).rejects.toThrow();
  });

  it("breaks a lock left behind by a crashed writer", async () => {
    await mkdir(lock());
    await makeStale(lock());
    await writeEffort(file, "high");
    expect(await readFile(file, "utf8")).toBe("effort=high\n");
    await expect(access(lock())).rejects.toThrow();
  });

  it("gives up at the deadline on a stale lock it can't remove, and later writes still go", async () => {
    const { waitMs } = lockTimings;
    lockTimings.waitMs = 200;
    try {
      await mkdir(lock());
      await writeFile(join(lock(), "stray"), "");
      await makeStale(lock());
      await expect(writeVoice(file, "on")).rejects.toThrow("held by another writer");
      await rm(lock(), { recursive: true });
      await writeVoice(file, "off");
      expect(await readFile(file, "utf8")).toBe("voice=off\n");
    } finally {
      lockTimings.waitMs = waitMs;
    }
  });
});
