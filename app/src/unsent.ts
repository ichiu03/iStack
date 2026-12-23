// What the user has typed to Alfred and not sent, kept over a restart: a small file beside the
// settings that only they can read. It goes nowhere else, not into the repo or a log.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { settingsPath } from "../../engine/src/api.ts";

export const unsentPath = (env: NodeJS.ProcessEnv): string =>
  join(dirname(settingsPath(env)), "unsent-words");

/** "" when there is none, or it can't be read. */
export function readUnsent(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** Written at once, as the app may be quitting; with nothing to keep, there is no file. */
export function keepUnsent(file: string, text: string): void {
  if (!text) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode: 0o600 });
}
