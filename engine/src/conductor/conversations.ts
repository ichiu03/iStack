// Where a ticket's conversation is kept between its runs, so that the agent that began it goes on with
// it. It holds the account's email and this Mac's paths, so it stays in the engine's own folder, for the
// user alone and out of every worker's reach, and nothing of it is ever put in a log, an error, a brief
// or on GitHub: what is thrown here is always the engine's own words. A runner that works elsewhere, such
// as the cloud job, keeps it behind the same interface. See docs/architecture.md, "One agent per ticket".
import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { TicketKey } from "../api.ts";

/** The conversation of a ticket's run `attempt`, as a file its agent can go on from. */
export interface Conversation {
  attempt: number;
  file: string;
}

export interface Conversations {
  /** The folder it is all in, which no worker may read or write. */
  readonly folder: string;
  /** Keeps the conversation in `file` as the run's, in place of any its ticket had. */
  save(run: TicketKey & { attempt: number }, file: string): Promise<void>;
  /** The ticket's latest; null when it has none. Throws why one that is there can't be used. */
  latest(ticket: TicketKey): Promise<Conversation | null>;
  /** Deletes all of the ticket's. */
  drop(ticket: TicketKey): Promise<void>;
  /** The tickets that have one. */
  tickets(): Promise<TicketKey[]>;
}

/** Where conversations are kept on this Mac: beside the ticket store. */
export const conversationsBeside = (storeFile: string) => join(dirname(storeFile), "conversations");

/** Past this one isn't kept or gone on from: it is too long for a model to read again. */
export const MOST_BYTES = 32 * 1024 * 1024;

const TOO_LONG = "it is too long";
const UNREADABLE = "it can't be read";

/** The file's whole lines: a run that was stopped may have left half of its last one. */
async function wholeLines(file: string): Promise<Buffer> {
  const from = await open(file, "r").catch(() => null);
  if (!from) throw new Error(UNREADABLE);
  try {
    if ((await from.stat()).size > MOST_BYTES) throw new Error(TOO_LONG);
    const all = await from.readFile();
    return all.subarray(0, all.lastIndexOf("\n") + 1);
  } finally {
    await from.close();
  }
}

/** The names in a folder that aren't hidden; none when there is no such folder. */
const listed = async (dir: string): Promise<string[]> =>
  (await readdir(dir).catch(() => [])).filter((name) => !name.startsWith("."));

const NAME = /^(\d+)\.jsonl$/;

/** Conversations in `folder` on this Mac: `<owner>/<name>/<ticket>/<attempt>.jsonl`. */
export function conversationsIn(folder: string): Conversations {
  const dirOf = ({ repo, number }: TicketKey) => join(folder, repo, String(number));
  return {
    folder,
    async save({ attempt, ...ticket }, file) {
      const text = await wholeLines(file);
      const dir = dirOf(ticket);
      const [owner = ""] = ticket.repo.split("/");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const one of [folder, join(folder, owner), join(folder, ticket.repo), dir]) {
        await chmod(one, 0o700);
      }
      const name = `${attempt}.jsonl`;
      const partial = join(dir, `.${name}.${randomUUID()}`);
      const to = await open(partial, "wx", 0o600);
      try {
        await to.writeFile(text);
        await to.sync();
      } finally {
        await to.close();
      }
      await rename(partial, join(dir, name));
      for (const old of await readdir(dir)) if (old !== name) await rm(join(dir, old));
    },
    async latest(ticket) {
      const attempts = (await listed(dirOf(ticket))).flatMap((name) => {
        const attempt = NAME.exec(name)?.[1];
        return attempt ? [Number(attempt)] : [];
      });
      if (!attempts.length) return null;
      const attempt = Math.max(...attempts);
      const file = join(dirOf(ticket), `${attempt}.jsonl`);
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) throw new Error(UNREADABLE);
      if (info.size > MOST_BYTES) throw new Error(TOO_LONG);
      return { attempt, file };
    },
    drop: (ticket) => rm(dirOf(ticket), { recursive: true, force: true }),
    async tickets() {
      const under = async (path: string) =>
        (await listed(join(folder, path))).map((name) => join(path, name));
      const owners = await listed(folder);
      const repos = (await Promise.all(owners.map(under))).flat();
      const all = (await Promise.all(repos.map(under))).flat();
      return all.flatMap((path) => {
        const [, repo, number] = /^([^/]+\/[^/]+)\/(\d+)$/.exec(path) ?? [];
        return repo ? [{ repo, number: Number(number) }] : [];
      });
    },
  };
}
