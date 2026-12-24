// What the engine keeps on disk of each run it has on GitHub's machines, so that an engine that is
// killed at any moment finds the same run again, never starts a second, and can read its answer: what it
// asked for, the private key the answer is sealed to, and how far it got. In a folder beside the store
// that no worker may read, each file for the user alone, written whole or not at all, and deleted once
// the run's end is recorded.
import { readdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TicketKey } from "../api.ts";
import type { CloudInputs, CloudRequest } from "./cloud-result.ts";
import { writePrivate } from "./private-file.ts";

type AttemptOf = TicketKey & { attempt: number };

/** Where all of it is kept: beside the ticket store. */
export const cloudBeside = (storeFile: string) => join(dirname(storeFile), "cloud");

export interface KeptRun {
  request: CloudRequest;
  /** What of it GitHub is given. */
  inputs: CloudInputs;
  privateKey: string;
  /** The branch whose workflow runs: the repo's default one. */
  ref: string;
  /** When GitHub was last asked for it, and how often, before the asking; null when it never was. */
  asked: { at: string; times: number } | null;
  /** GitHub's id for the run, once known. */
  run: number | null;
  /** More runs GitHub started for it, asked again: stopped, and counted as well. */
  extra: number[];
  /** The user stopped it. */
  stop: boolean;
  /**
   * The ticket's run it was, once that ended though GitHub was asked for more runs than it had listed: it
   * may still start one, or though one GitHub named may still work (`loose`): so this is kept, without the
   * key, to find and stop them (cloud-strays.ts). `since`: when the ticket's run ended.
   */
  stray?: AttemptOf & { since: string; loose: number[] };
}

/** The most a run may cost, as GitHub is told: what it counts for until it is over, and after. */
export const fullUsd = (usd: number, hard: number): string => (usd * hard).toFixed(2);

const dirOf = (folder: string, { repo }: TicketKey) => join(folder, repo);
const nameOf = ({ number, attempt }: AttemptOf) => `${number}-${attempt}`;
const fileOf = (folder: string, of: AttemptOf) => join(dirOf(folder, of), `${nameOf(of)}.json`);

/** Where the run's conversation stands until it is kept for the ticket's next run. */
export const transcriptFile = (folder: string, of: AttemptOf) =>
  join(dirOf(folder, of), `${nameOf(of)}.jsonl`);

/** Where a call too long for an argument stands while gh reads it. */
export const callFile = (folder: string, of: AttemptOf) =>
  join(dirOf(folder, of), `${nameOf(of)}.call`);

export const keepRun = (folder: string, of: AttemptOf, kept: KeptRun) =>
  writePrivate(folder, fileOf(folder, of), JSON.stringify(kept));

/** What was kept of a run; null when nothing was, so nothing can have been asked of GitHub. */
export const keptRun = (folder: string, of: AttemptOf) => readKept(fileOf(folder, of));

async function readKept(file: string): Promise<KeptRun | null> {
  const text = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  return text === null ? null : (JSON.parse(text) as KeptRun);
}

/** Deletes what a run handed over or was sent, which is no use once it is over. */
export async function forgetWork(folder: string, of: AttemptOf): Promise<void> {
  for (const file of [transcriptFile(folder, of), callFile(folder, of)]) {
    await rm(file, { force: true });
  }
}

/** Deletes all that was kept of a run. */
export async function forgetRun(folder: string, of: AttemptOf): Promise<void> {
  await rm(fileOf(folder, of), { force: true });
  await forgetWork(folder, of);
}

/**
 * Deletes what is kept of runs that are over: an engine may stop before it does. `open` is asked for
 * only once the files are listed, so one that starts meanwhile keeps its own. Answers those that GitHub
 * may still start or work on (`stray`), which stay.
 */
export async function forgetOthers(folder: string, open: () => AttemptOf[]): Promise<KeptRun[]> {
  const strays: KeptRun[] = [];
  const all = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  const going = new Set(open().map((one) => join(dirOf(folder, one), nameOf(one))));
  for (const { name, parentPath } of all.filter((one) => one.isFile())) {
    // Only the file's own name is cut at a dot: a repo's may have one.
    const run = join(parentPath, name.split(".")[0] ?? "");
    if (going.has(run)) continue;
    const file = join(parentPath, name);
    const kept = name.endsWith(".json") ? await readKept(file).catch(() => null) : null;
    if (kept?.stray) strays.push(kept);
    else await rm(file, { force: true });
  }
  return strays;
}
