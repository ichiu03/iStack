// Electron's own download, the one install script that is run for a copy of a repo's code: of the package
// its lockfile pins, which checks what it gets. Without it that copy's app can't be opened.
import { constants, existsSync } from "node:fs";
import { cp } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** The script, in a folder whose packages are installed. */
export const ELECTRON = "node_modules/electron/install.js";

/** Where that script keeps what it got, in the user's home folder. */
const electronCache = () =>
  join(homedir(), process.platform === "darwin" ? "Library/Caches/electron" : ".cache/electron");

/**
 * What the script is told, with a copy in `tmp` of the user's downloads of Electron (which on a Mac
 * shares their blocks), never the folder itself: whatever it put there, the user's own builds would use.
 */
export async function electronVars(tmp: string): Promise<{ electron_config_cache: string }> {
  const cache = join(tmp, "electron");
  if (existsSync(electronCache())) {
    await cp(electronCache(), cache, { recursive: true, mode: constants.COPYFILE_FICLONE });
  }
  return { electron_config_cache: cache };
}
