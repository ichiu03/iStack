// A file beside the settings that the skill's scripts print on a call (agent-drafts.sh, rough.sh), so he
// has what it holds even while iStack is closed.
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { sameRepo } from "../repos.ts";

/**
 * Where the file `name` is for calls about `repo`: beside the settings for iStack's own (`own`), and for any
 * other in a folder of its own there, so no call reads out another repo's. The scripts find it by the folder
 * the call is in (the skill's whose.sh).
 */
export function callFile(
  name: string,
  { settingsFile, repo, own = repo }: { settingsFile: string; repo: string; own?: string },
): string {
  const home = dirname(settingsFile);
  if (sameRepo(repo, own)) return join(home, name);
  return join(home, "calls", ...repo.toLowerCase().split("/"), name);
}

export class CallFile {
  readonly #file: string;
  /** What the file holds; null until it has been read. */
  #text: string | null = null;

  constructor(file: string) {
    this.#file = file;
  }

  /** Brings the file up to date, whole or not at all: a call may read it at any moment. */
  async write(text: string): Promise<void> {
    this.#text ??= await readFile(this.#file, "utf8").catch(() => "");
    if (text === this.#text) return;
    await mkdir(dirname(this.#file), { recursive: true });
    const made = `${this.#file}.${process.pid}`;
    await writeFile(made, text, { mode: 0o600 });
    await chmod(made, 0o600);
    await rename(made, this.#file);
    this.#text = text;
  }
}
