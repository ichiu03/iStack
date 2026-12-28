// What a call asks of the engine: one small file per ask in `rough-asked/`, beside the settings, written
// whole by the skill's `rough.sh` and taken away once the store has it. So asking needs no answer, and
// what was asked is there whatever becomes of the call, or while iStack is closed.
import { readdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { log } from "../alfred/words.ts";
import { ROUGH_KINDS, type RoughKind } from "../api.ts";
import { kindOf, readPlain } from "../calls/files.ts";
import { plain } from "../review/plain.ts";
import { ROUGH_NAME, type RoughAsk } from "./rows.ts";

export const askedFolder = (settingsFile: string) => join(dirname(settingsFile), "rough-asked");

const LONGEST = { title: 120, ask: 20_000 };

/** The user has heard of the end; it is to end or be let go; or it is to be tried again. */
export const SAYS = ["seen", "stop", "again"] as const;
export type RoughSays = (typeof SAYS)[number];

/** `repos`: the ones on GitHub that the copy the call is in has as its remotes, as `owner/name`. */
export type Asked = { id: string; repos: string[] } & (
  | { does: "make"; ask: RoughAsk }
  | { does: "unread" }
  | { does: RoughSays }
);

/** What is asked for, fit to keep; null when it isn't all there. */
export function askOf({ kind, title, ask }: Record<string, unknown>): RoughAsk | null {
  if (!ROUGH_KINDS.includes(kind as RoughKind)) return null;
  if (typeof title !== "string" || typeof ask !== "string") return null;
  const named = plain(title.replace(/\s+/g, " ").trim(), LONGEST.title);
  const words = plain(ask.trim(), LONGEST.ask, true);
  return named && words ? { kind: kind as RoughKind, title: named, ask: words } : null;
}

function read(text: string): Asked | null {
  let raw: Record<string, unknown>;
  try {
    raw = Object(JSON.parse(text));
  } catch {
    return null;
  }
  const { id, does, repo } = raw;
  if (typeof id !== "string" || !ROUGH_NAME.test(id)) return null;
  const of = { id, repos: typeof repo === "string" ? repo.split("\n").filter(Boolean) : [] };
  if (SAYS.includes(does as RoughSays)) return { ...of, does: does as RoughSays };
  const ask = does === "make" && of.repos.length ? askOf(raw) : null;
  return ask ? { ...of, does: "make", ask } : { ...of, does: "unread" };
}

/** The ask in a plain file; null for one that can't be read, which is said. */
async function readAsk(file: string): Promise<Asked | null> {
  const found = await readPlain(file);
  const asked = found && "text" in found ? read(found.text) : null;
  if (!asked) log(new Error(`an ask for a rough version couldn't be read: ${basename(file)}`));
  return asked;
}

/**
 * Gives `take` each ask there is, the first by name first, and takes its file away once that says it has
 * it; one it leaves is there at the next look. Only plain files in the real folder: a link's target is
 * somebody else's, and nothing in it is read or removed.
 */
export async function takeAsked(folder: string, take: (asked: Asked) => boolean): Promise<void> {
  if ((await kindOf(folder)) !== "folder") return;
  const names = await readdir(folder);
  for (const name of names.filter((one) => /^[^.].*\.json$/.test(one)).sort()) {
    const file = join(folder, name);
    if ((await kindOf(file)) !== "file") continue;
    const asked = await readAsk(file);
    if (!asked || take(asked)) await unlink(file);
  }
}
