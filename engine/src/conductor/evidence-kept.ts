// Where what runs showed (evidence.ts) is kept: `evidence/<owner>/<name>/<ticket>/<attempt>/`, beside the
// ticket store, with a folder for each proof and `shown.json` (RunShown), which is written last, so a
// run's evidence is there whole or not at all. For the user alone: no worker may read it, and nothing
// here puts any of it on GitHub. It outlives the ticket, and goes when it is old, or when all of it
// takes too much room, the oldest first.
import { readdir, readFile, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { RunShown, TicketKey } from "../api.ts";
import { dropTree, goneName } from "./drop-tree.ts";
import { SHOWN_LIMITS, type Taken } from "./evidence.ts";
import { readUntrusted } from "./isolation.ts";
import { writePrivate } from "./private-file.ts";

/** How long evidence is kept, and how much of it there may be. */
export const KEPT = { days: 90, bytes: 2 * 1024 * 1024 * 1024 };

type RunKey = TicketKey & { attempt: number };

export interface Evidence {
  /** The folder it is all in, which no worker may read or write. */
  readonly folder: string;
  /** Keeps what a run showed, in place of any it had. */
  save(run: RunKey, taken: readonly Taken[], notes: readonly string[], now: Date): Promise<void>;
  /** What each of the ticket's runs showed, first to last. */
  of(ticket: TicketKey): Promise<RunShown[]>;
  /** A file of one proof, as `of` names it; null when it isn't there. */
  file(run: RunKey, name: string, file: string): Promise<Buffer | null>;
  /** Deletes what is old, or over the room there is, and what an earlier go left half deleted. */
  tidy(now: Date): Promise<void>;
}

/** Where evidence is kept on this Mac. */
export const evidenceBeside = (storeFile: string) => join(dirname(storeFile), "evidence");

const listed = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
const INDEX = "shown.json";

/** What a folder's files take up. */
async function sizeOf(dir: string): Promise<number> {
  const names = await readdir(dir, { recursive: true });
  const sizes = names.map((name) =>
    stat(join(dir, name)).then(
      (info) => (info.isFile() ? info.size : 0),
      () => 0,
    ),
  );
  return (await Promise.all(sizes)).reduce((sum, one) => sum + one, 0);
}

export function evidenceIn(folder: string, most = KEPT): Evidence {
  const ticketDir = ({ repo, number }: TicketKey) => join(folder, repo, String(number));
  const runDir = (run: RunKey) => join(ticketDir(run), String(run.attempt));
  const read = async (dir: string): Promise<RunShown | null> => {
    try {
      return JSON.parse(await readFile(join(dir, INDEX), "utf8")) as RunShown;
    } catch {
      return null; // half of one: its engine stopped as it wrote it
    }
  };
  /** The folders of every run, by their paths; one half deleted by the name it had. */
  const all = async () => {
    let dirs = [folder];
    for (let depth = 0; depth < 4; depth += 1) {
      const under = dirs.map(async (dir) => (await listed(dir)).map((name) => join(dir, name)));
      dirs = (await Promise.all(under)).flat();
    }
    const end = goneName("");
    return [...new Set(dirs.map((dir) => (dir.endsWith(end) ? dir.slice(0, -end.length) : dir)))];
  };
  /** The folder, and those above it that this leaves empty. */
  const drop = async (dir: string) => {
    await dropTree(dir);
    for (let up = dirname(dir); up !== folder; up = dirname(up)) await rmdir(up).catch(() => {});
  };
  return {
    folder,
    async save(run, taken, notes, now) {
      const dir = runDir(run);
      await dropTree(dir);
      for (const { shown, bytes } of taken) {
        for (const [file, content] of bytes)
          await writePrivate(folder, join(dir, shown.name, file), content);
      }
      const shown = taken.map((one) => one.shown);
      const index: RunShown = {
        attempt: run.attempt,
        at: now.toISOString(),
        notes: [...notes],
        shown,
      };
      await writePrivate(folder, join(dir, INDEX), JSON.stringify(index));
    },
    async of(ticket) {
      const dir = ticketDir(ticket);
      const attempts = (await listed(dir)).filter((name) => /^\d+$/.test(name));
      const kept = await Promise.all(attempts.map((name) => read(join(dir, name))));
      return kept.filter((one) => one !== null).sort((a, b) => a.attempt - b.attempt);
    },
    async file(run, name, file) {
      const kept = (await read(runDir(run)))?.shown.find((one) => one.name === name);
      if (!kept?.files.some((one) => one.file === file)) return null;
      return readUntrusted(join(runDir(run), name, file), SHOWN_LIMITS.bytes);
    },
    async tidy(now) {
      const oldest = now.getTime() - most.days * 86_400_000;
      const runs = await Promise.all(
        (await all()).map(async (dir) => ({ dir, at: Date.parse((await read(dir))?.at ?? "") })),
      );
      let room = most.bytes;
      // The newest first. One with no index is half of one, and goes.
      for (const { dir, at } of runs.sort((a, b) => (b.at || 0) - (a.at || 0))) {
        if (at > oldest) room -= await sizeOf(dir);
        if (!(at > oldest) || room < 0) await drop(dir);
      }
    },
  };
}
