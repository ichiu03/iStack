// What the window keeps over a restart, as the words not sent, each in a file beside the settings.
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { keep, keptPath, readKept } from "../src/kept.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "istack-unsent-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

test("they come back as they were, from beside the settings, for the user alone to read", () => {
  const file = keptPath({ ISTACK_SETTINGS: join(dir, "new", "settings") }, "unsent-words");
  expect(file).toBe(join(dir, "new", "unsent-words"));
  expect(readKept(file)).toBe("");
  keep(file, "Search is slow.\nOn every list – always");
  expect(readKept(file)).toBe("Search is slow.\nOn every list – always");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  keep(file, "");
  expect(existsSync(file)).toBe(false);
  keep(file, ""); // none to take away
});

test("a file others could read is theirs alone after the next word", () => {
  const file = join(dir, "unsent-words");
  writeFileSync(file, "old", { mode: 0o644 });
  chmodSync(file, 0o644);
  keep(file, "new");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readdirSync(dir)).toEqual(["unsent-words"]); // nothing half-written is left
});

test("a file that can't be read as words is set aside, not written over", () => {
  const file = join(dir, "unsent-words");
  const bytes = Buffer.from([0x68, 0x69, 0xff, 0xfe]);
  writeFileSync(file, bytes);
  expect(readKept(file)).toBe("");
  keep(file, "a");
  expect(readFileSync(`${file}.unread`)).toEqual(bytes);
  expect(readKept(file)).toBe("a");
});
