// A conversation that comes back from GitHub's machines, cut to what was said in it. Claude Code's file
// holds more than words: which folder and permissions it goes on with, say, which an agent there could
// have written for the ticket's next run, on the Mac. A run that goes on with it needs none of those.

import { setImmediate as nextTurn } from "node:timers/promises";

interface Line {
  type?: unknown;
  uuid?: unknown;
  parentUuid?: unknown;
  permissionMode?: unknown;
}

const WORDS = new Set<unknown>(["user", "assistant", "system"]);

/** How many lines are read before anything else gets a turn. */
const LINES = 300;

/** The entries of its lines; throws at one that isn't JSON, but for a last one cut off as it was written. */
async function entriesIn(text: string): Promise<Line[]> {
  const lines = text.split("\n");
  const refuse = () => {
    throw new Error("it isn't a conversation of Claude Code's");
  };
  const entries: Line[] = [];
  for (const [i, line] of lines.entries()) {
    if (i % LINES === 0) await nextTurn();
    const entry = line && parsed(line, i < lines.length - 1 ? refuse : () => null);
    if (typeof entry === "object" && entry) entries.push(entry);
  }
  return entries;
}

function parsed(line: string, otherwise: () => null): Line | null {
  try {
    return JSON.parse(line) as Line | null;
  } catch {
    return otherwise();
  }
}

/**
 * The file `text` with only what the user, the agent and Claude Code itself said. Each entry names the
 * one it follows, and Claude Code reads no further back than an entry that is missing, so one that
 * followed something left out is made to follow what came before that. Throws when it isn't one. The rest
 * of the engine gets its turns meanwhile: an agent on GitHub's machine wrote it, as long as it liked.
 */
export async function onlyWords(text: string): Promise<string> {
  /** Each entry left out, and the last one before it that is kept. */
  const before = new Map<unknown, unknown>();
  const follows = ({ parentUuid }: Line) =>
    before.has(parentUuid) ? before.get(parentUuid) : parentUuid;
  const kept: string[] = [];
  for (const [i, entry] of (await entriesIn(text)).entries()) {
    if (i % LINES === 0) await nextTurn();
    const parentUuid = follows(entry);
    if (WORDS.has(entry.type)) {
      kept.push(`${JSON.stringify({ ...entry, permissionMode: undefined, parentUuid })}\n`);
    } else if (entry.uuid) before.set(entry.uuid, parentUuid ?? null);
  }
  return kept.join("");
}
