// A conversation that comes back from GitHub's machines, cut to what was said in it. Claude Code's file
// holds more than words: which folder and permissions it goes on with, say, which an agent there could
// have written for the ticket's next run, on the Mac. A run that goes on with it needs none of those.

interface Line {
  type?: unknown;
  uuid?: unknown;
  parentUuid?: unknown;
  permissionMode?: unknown;
}

const WORDS = new Set<unknown>(["user", "assistant", "system"]);

const read = (line: string): Line | null => {
  try {
    const entry = JSON.parse(line) as Line | null;
    return typeof entry === "object" ? entry : null;
  } catch {
    return null; // a last line cut off as it was written
  }
};

/**
 * The file `text` with only what the user, the agent and Claude Code itself said. Each entry names the
 * one it follows, and Claude Code reads no further back than an entry that is missing, so one that
 * followed something left out is made to follow what came before that.
 */
export function onlyWords(text: string): string {
  /** Each entry left out, and the last one before it that is kept. */
  const before = new Map<unknown, unknown>();
  const follows = ({ parentUuid }: Line) =>
    before.has(parentUuid) ? before.get(parentUuid) : parentUuid;
  const entries = text.split("\n").flatMap((line) => read(line) ?? []);
  const kept = entries.flatMap((entry) => {
    const parentUuid = follows(entry);
    if (WORDS.has(entry.type)) {
      return `${JSON.stringify({ ...entry, permissionMode: undefined, parentUuid })}\n`;
    }
    if (entry.uuid) before.set(entry.uuid, parentUuid ?? null);
    return [];
  });
  return kept.join("");
}
