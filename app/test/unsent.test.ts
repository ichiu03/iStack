// The words typed to Alfred and not sent, kept in a file beside the settings.
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { keepUnsent, readUnsent, unsentPath } from "../src/unsent.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "istack-unsent-"));
});
afterEach(() => rmSync(dir, { recursive: true }));

test("they come back as they were, from beside the settings, for the user alone to read", () => {
  const file = unsentPath({ ISTACK_SETTINGS: join(dir, "new", "settings") });
  expect(file).toBe(join(dir, "new", "unsent-words"));
  expect(readUnsent(file)).toBe("");
  keepUnsent(file, "Search is slow.\nOn every list – always");
  expect(readUnsent(file)).toBe("Search is slow.\nOn every list – always");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  keepUnsent(file, "");
  expect(existsSync(file)).toBe(false);
  keepUnsent(file, ""); // none to take away
});
