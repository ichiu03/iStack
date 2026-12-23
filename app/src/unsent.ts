// What the user has typed to Alfred and not sent, kept over a restart: a small file beside the
// settings that only they can read. It goes nowhere else, not into the repo or a log.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { settingsPath } from "../../engine/src/api.ts";

export const unsentPath = (env: NodeJS.ProcessEnv): string =>
  join(dirname(settingsPath(env)), "unsent-words");

/** "" when there is none, or it can't be read; one that is there is then set aside, not written over. */
export function readUnsent(file: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  } catch {
    if (existsSync(file)) renameSync(file, `${file}.unread`);
    return "";
  }
}

/**
 * Written at once, as the app may be quitting, and swapped in whole, so a crash leaves the old words
 * or the new; with nothing to keep, there is no file.
 */
export function keepUnsent(file: string, text: string): void {
  if (!text) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  const next = `${file}.${process.pid}`;
  rmSync(next, { force: true }); // one a crash left keeps its own mode
  writeFileSync(next, text, { mode: 0o600 });
  renameSync(next, file);
}
