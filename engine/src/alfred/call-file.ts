// A file beside the settings that the skill's scripts print on a call (agent-drafts.sh, rough.sh), so he
// has what it holds even while iStack is closed.
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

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
