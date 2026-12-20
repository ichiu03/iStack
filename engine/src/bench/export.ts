// Copies a run's records out as they are written. In the container the run itself lives on the
// container's own disk, where attempts' clones, packages and caches are fast and end with it; only
// the records go to the folder mounted from the host, so a container that dies loses at most the
// attempts that were running.
import { copyFile, cp, lstat, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import type { AttemptPaths } from "./attempt.ts";

const RECORDS = ["run.json", "results.jsonl", "ledger.jsonl"];

export class Exporter {
  readonly from: string;
  readonly to: string;
  /** One copy at a time, so an older results file never lands on a newer one. */
  #last: Promise<void> = Promise.resolve();

  constructor(runDir: string, exportDir: string) {
    this.from = runDir;
    this.to = join(exportDir, basename(runDir));
  }

  /** The run's own files. */
  records(): Promise<void> {
    return this.#next(async () => {
      await mkdir(this.to, { recursive: true, mode: 0o700 });
      for (const name of RECORDS) await copyFile(join(this.from, name), join(this.to, name));
    });
  }

  /**
   * An ended attempt's files, then the run's: its log, prompt, outbox, transcripts, bundle, diff
   * and grading log, never its temp folder (caches and packages).
   */
  async attempt(paths: AttemptPaths): Promise<void> {
    const beside = (ext: string) => paths.log.replace(/\.log$/, ext);
    const files = [".prompt.md", ".out"].map(beside);
    const kept = [paths.log, paths.config, paths.bundle, paths.diff, paths.grading, ...files];
    await this.#next(async () => {
      for (const path of kept) await this.#copy(path);
    });
    return this.records();
  }

  /** Files and folders only: a link or device the attempt made stays in the container. */
  async #copy(path: string): Promise<void> {
    if (!(await lstat(path).catch(() => null))) return;
    const plain = async (one: string) => {
      const info = await lstat(one);
      return info.isFile() || info.isDirectory();
    };
    const to = join(this.to, path.slice(this.from.length));
    await cp(path, to, { recursive: true, filter: plain });
  }

  #next(work: () => Promise<void>): Promise<void> {
    const next = this.#last.catch(() => {}).then(work);
    this.#last = next;
    return next;
  }
}
