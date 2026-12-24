// What the engine keeps on disk of each run it has on GitHub's machines, so that an engine that is
// killed at any moment finds the same run again, never starts a second, and can read its answer: what it
// asked for, the private key the answer is sealed to, and how far it got. In a folder beside the store
// that no worker may read, each file for the user alone, written whole or not at all, and deleted once
// the run's end is recorded.
import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TicketKey } from "../api.ts";
import type { CloudRequest } from "./cloud-result.ts";

export interface KeptRun {
  request: CloudRequest;
  privateKey: string;
  /** The branch whose workflow runs: the repo's default one. */
  ref: string;
  /** GitHub may have been asked for it. */
  asked: boolean;
  /** GitHub's id for the run, once known. */
  run: number | null;
  /** The user stopped it. */
  stop: boolean;
}

/** The most a run may cost, as GitHub is told: what it counts for until it is over, and after. */
export const fullUsd = (usd: number, hard: number): string => (usd * hard).toFixed(2);

type AttemptOf = TicketKey & { attempt: number };

const dirOf = (folder: string, { repo }: TicketKey) => join(folder, repo);
const nameOf = ({ number, attempt }: AttemptOf) => `${number}-${attempt}`;
const fileOf = (folder: string, of: AttemptOf) => join(dirOf(folder, of), `${nameOf(of)}.json`);

/** Where the run's conversation stands until it is kept for the ticket's next run. */
export const transcriptFile = (folder: string, of: AttemptOf) =>
  join(dirOf(folder, of), `${nameOf(of)}.jsonl`);

/** Where a call too long for an argument stands while gh reads it. */
export const callFile = (folder: string, of: AttemptOf) =>
  join(dirOf(folder, of), `${nameOf(of)}.call`);

/** Writes a file whole, for the user alone. */
export async function writePrivate(folder: string, file: string, text: string | Buffer) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const one of [folder, dirname(dir), dir]) await chmod(one, 0o700);
  const partial = join(dir, `.${randomUUID()}`);
  const to = await open(partial, "wx", 0o600);
  try {
    await to.writeFile(text);
    await to.sync();
  } finally {
    await to.close();
  }
  await rename(partial, file);
}

export const keepRun = (folder: string, of: AttemptOf, kept: KeptRun) =>
  writePrivate(folder, fileOf(folder, of), JSON.stringify(kept));

/** What was kept of a run; null when nothing was, so nothing can have been asked of GitHub. */
export async function keptRun(folder: string, of: AttemptOf): Promise<KeptRun | null> {
  const text = await readFile(fileOf(folder, of), "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return text === null ? null : (JSON.parse(text) as KeptRun);
}

/** Deletes all that was kept of a run. */
export async function forgetRun(folder: string, of: AttemptOf): Promise<void> {
  for (const file of [fileOf(folder, of), transcriptFile(folder, of), callFile(folder, of)]) {
    await rm(file, { force: true });
  }
}

/**
 * Deletes what is kept of runs that are over: an engine may stop before it does. `open` is asked for
 * only once the files are listed, so one that starts meanwhile keeps its own.
 */
export async function forgetOthers(folder: string, open: () => AttemptOf[]): Promise<void> {
  const all = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  const going = new Set(open().map((one) => join(dirOf(folder, one), nameOf(one))));
  for (const { name, parentPath } of all.filter((one) => one.isFile())) {
    // Only the file's own name is cut at a dot: a repo's may have one.
    const run = join(parentPath, name.split(".")[0] ?? "");
    if (!going.has(run)) await rm(join(parentPath, name), { force: true });
  }
}
