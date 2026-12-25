// Where what runs showed (evidence.ts) is kept: `evidence/<owner>/<name>/<ticket>/<attempt>/`, beside the
// ticket store, with a folder for each proof and `shown.json` (RunShown). It is written beside that, as
// `<attempt>.new`, and gets its name once all of it is there, so a run's evidence is there whole or not at all. For the user alone: no worker may read it, and nothing
// here puts any of it on GitHub. It outlives the ticket, and goes when it is old, or when all of it
// takes too much room, the oldest first.
import { readdir, readFile, rename, rmdir, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { RunShown, TicketKey } from "../api.ts";
import { GONE, removeAll } from "./delete.ts";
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
  /** Changes what is said with what is kept of a run, and nothing else of it; false when nothing is kept. */
  renote(run: RunKey, notes: readonly string[]): Promise<boolean>;
  /** What each of the ticket's runs showed, first to last. */
  of(ticket: TicketKey): Promise<RunShown[]>;
  /** A file of one proof, as `of` names it; null when it isn't there. */
  file(run: RunKey, name: string, file: string): Promise<Buffer | null>;
  /** Deletes what is old, or over the room there is, and what an earlier go left half deleted. */
  tidy(now: Date): Promise<void>;
}

/** Where evidence is kept on this Mac. */
export const evidenceBeside = (storeFile: string) => join(dirname(storeFile), "evidence");

/** Every file kept of the ticket's runs, as a pull request names it: `<proof>/<file>`. */
export async function keptFiles(evidence: Evidence, ticket: TicketKey): Promise<string[]> {
  const proofs = (await evidence.of(ticket)).flatMap(({ shown }) => shown);
  return proofs.flatMap(({ name, files }) => files.map(({ file }) => `${name}/${file}`));
}

/** The evidence of an engine with these places: beside its store by default. */
export const evidenceOf = (at: { evidence?: Evidence; storeFile: string }): Evidence =>
  at.evidence ?? evidenceIn(evidenceBeside(at.storeFile));

const listed = (dir: string): Promise<string[]> => readdir(dir).catch(() => []);
const INDEX = "shown.json";
/** What a run's folder is called while it is written, and how long that may take: older, its engine stopped. */
const newName = (dir: string) => `${dir}.new`;
const NEW_MS = 60 * 60_000;

/** What a folder's files take up; nothing once it is gone. */
async function sizeOf(dir: string): Promise<number> {
  const names = await readdir(dir, { recursive: true }).catch(() => []);
  const sizes = names.map((name) =>
    stat(join(dir, name)).then(
      (info) => (info.isFile() ? info.size : 0),
      () => 0,
    ),
  );
  return (await Promise.all(sizes)).reduce((sum, one) => sum + one, 0);
}

/** Those of `all` that `is` holds for, and the others. */
const split = <T>(all: T[], is: (one: T) => boolean) => [
  all.filter(is),
  all.filter((one) => !is(one)),
];

/** Whether what is half there was left so, and not by a save that is at work on it. */
async function isLeft(dir: string, now: Date): Promise<boolean> {
  const info = await stat(dir).catch(() => null);
  return info !== null && info.mtimeMs < now.getTime() - NEW_MS;
}

export function evidenceIn(folder: string, most = KEPT): Evidence {
  const ticketDir = ({ repo, number }: TicketKey) => join(folder, repo, String(number));
  const runDir = (run: RunKey) => join(ticketDir(run), String(run.attempt));
  const read = async (dir: string): Promise<RunShown | null> => {
    try {
      return JSON.parse(await readFile(join(dir, INDEX), "utf8")) as RunShown;
    } catch {
      return null; // none, or it is just being put there
    }
  };
  /** The folders of every run, by their paths, with those being written or deleted. */
  const all = async () => {
    let dirs = [folder];
    for (let depth = 0; depth < 4; depth += 1) {
      const under = dirs.map(async (dir) => (await listed(dir)).map((name) => join(dir, name)));
      dirs = (await Promise.all(under)).flat();
    }
    return dirs;
  };
  /** Deletes a folder, with what was left of an earlier go. */
  const gone = (dir: string) => removeAll(dir, { in: folder });
  /** The folder, and those above it that this leaves empty. */
  const drop = async (dir: string) => {
    await gone(dir);
    for (let up = dirname(dir); up !== folder; up = dirname(up)) await rmdir(up).catch(() => {});
  };
  /** A run's folder with when it was kept; 0 for one not whole. */
  const dated = async (dir: string) => {
    const index = dir.endsWith(newName("")) ? null : await read(dir);
    return { dir, at: Date.parse(index?.at ?? "") || 0 };
  };
  /** Every run there is, whole, and when it was kept. Deletes what an engine that stopped left half of. */
  const whole = async (now: Date) => {
    const [halves, dirs] = split(await all(), (dir) => GONE.test(basename(dir)));
    for (const dir of halves) await drop(dir);
    const [unfinished, runs] = split(await Promise.all(dirs.map(dated)), ({ at }) => !at);
    for (const { dir } of unfinished) if (await isLeft(dir, now)) await drop(dir);
    return runs;
  };
  return {
    folder,
    async save(run, taken, notes, now) {
      const dir = newName(runDir(run));
      await gone(dir);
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
      await gone(runDir(run));
      await rename(dir, runDir(run));
    },
    async renote(run, notes) {
      const kept = await read(runDir(run));
      if (!kept) return false;
      const index: RunShown = { ...kept, notes: [...notes] };
      await writePrivate(folder, join(runDir(run), INDEX), JSON.stringify(index));
      return true;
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
      let room = most.bytes;
      // The newest first.
      for (const { dir, at } of (await whole(now)).sort((a, b) => b.at - a.at)) {
        if (at > oldest) room -= await sizeOf(dir);
        if (at <= oldest || room < 0) await drop(dir);
      }
    },
  };
}
