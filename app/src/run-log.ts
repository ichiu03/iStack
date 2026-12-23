// The full log of a ticket's last run. The path is one the engine's board gave; the window only names
// the ticket, so it can't make the app read another file.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import type { Board, TicketKey } from "../../engine/src/api.ts";

/** Only the end of a longer log is shown: enough to read, and safe to hand to the window. */
export const LOG_BYTES = 512 * 1024;

const keyOf = ({ repo, number }: TicketKey) => `${repo}#${number}`;

/** Each ticket's log on this board; one with no run now keeps its log from `before`. */
export const logPaths = (
  { tickets }: Pick<Board, "tickets">,
  before = new Map<string, string>(),
): Map<string, string> => {
  const now = tickets.flatMap((one) => {
    const log = one.run?.attempt.log ?? one.last_try?.log;
    return log ? [[keyOf(one), log] as const] : [];
  });
  return new Map([...before, ...now]);
};

/** The end of the ticket's log, from its first whole line; throws for a ticket with none. */
export async function readRunLog(paths: Map<string, string>, key: TicketKey): Promise<string> {
  const path = paths.get(keyOf(key));
  if (!path) throw new Error("This ticket has no log to show.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error) => {
    throw error.code === "ENOENT" ? new Error("It is no longer on this Mac.") : error;
  });
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error("Its log isn't a file.");
    const start = Math.max(0, stat.size - LOG_BYTES);
    const buffer = Buffer.alloc(Math.min(stat.size, LOG_BYTES));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const text = buffer.toString("utf8", 0, bytesRead);
    return start === 0 ? text : `(only the end is shown)\n${text.slice(text.indexOf("\n") + 1)}`;
  } finally {
    await file.close();
  }
}
