// The sample web app (test-support/shown/web-app) as another repo, and a browser to open it in, for the
// tests of the engine's own tool that proves a change (engine/src/prove). The browser is the one a run really
// gets, downloaded once for all the tests of a run; ISTACK_TEST_BROWSER names another headless shell where
// that can't be had.
import { cpSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { getBrowser } from "../engine/src/conductor/browser.ts";
import { gitIn } from "./run-clone.ts";

/** Playwright's own folder, of the version these tests run with. */
export function playwrightCore(): string {
  const test = createRequire(createRequire(import.meta.url).resolve("@playwright/test"));
  const inner = createRequire(test.resolve("playwright/package.json"));
  return dirname(inner.resolve("playwright-core/package.json"));
}

/** A ticket store of the tests' own, for an engine that keeps the browser beside it. */
export const TEST_DB = join(tmpdir(), "test-browser", "conductor.db");

/** A folder as the engine makes one (conductor/browser.ts); in `dir`, when it is made of the one that is named. */
export async function browserIn(dir: string): Promise<string> {
  const program = process.env.ISTACK_TEST_BROWSER;
  if (!program) return getBrowser({ ISTACK_DB: TEST_DB });
  const to = join(dir, "browser");
  mkdirSync(join(to, "browser"), { recursive: true });
  symlinkSync(playwrightCore(), join(to, "playwright-core"));
  // Not a link: it looks for its files beside where it is.
  const starts = `#!/bin/sh\nexec "${program}" "$@"\n`;
  writeFileSync(join(to, "browser/chrome-headless-shell"), starts, { mode: 0o755 });
  return to;
}

/** The sample app in a repo of its own, `name` in `dir`, with one commit. */
export function webRepo(dir: string, name = "app"): string {
  const repo = join(realpathSync(dir), name);
  cpSync(join(import.meta.dirname, "shown/web-app"), repo, { recursive: true });
  gitIn(repo, "init", "--quiet", "--initial-branch=main");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "--quiet", "-m", "A list");
  return repo;
}
