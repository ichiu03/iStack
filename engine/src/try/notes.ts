// What the agent that did the work adds to the page (`--notes <file.json>`): the change in plain
// words, at most three things to click, which pictures show it, what isn't proven, and its pick for
// the user's call. Every field may be left out; the page then says so or uses the pull request's
// own words.
import { readFile } from "node:fs/promises";

/** One thing to click, and what should then happen. */
export interface Click {
  do: string;
  see: string;
}

export interface Notes {
  changed: string[];
  clicks: Click[];
  /** Pictures from CI by file name, best first, each with what it shows. */
  pictures: { file: string; shows: string }[];
  unproven: string[];
  /** What the agent would do in the user's place, and why. */
  pick: string | null;
}

export const NO_NOTES: Notes = { changed: [], clicks: [], pictures: [], unproven: [], pick: null };
export const MOST_CLICKS = 3;

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

function texts(value: unknown, name: string): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every(isText)) return value;
  throw new Error(`The notes' "${name}" must be a list of sentences.`);
}

/** A list of objects that each have these two texts and nothing else needed. */
function pairs<A extends string, B extends string>(value: unknown, name: string, a: A, b: B) {
  if (value === undefined) return [];
  const fits = (one: unknown): one is Record<A | B, string> => {
    const fields = one as Record<string, unknown> | null;
    return typeof fields === "object" && isText(fields?.[a]) && isText(fields?.[b]);
  };
  if (Array.isArray(value) && value.every(fits)) return value;
  throw new Error(`The notes' "${name}" must be a list of { "${a}", "${b}" }.`);
}

export function parseNotes(text: string): Notes {
  const raw = JSON.parse(text) as Record<string, unknown> | null;
  if (typeof raw !== "object" || raw === null) throw new Error("The notes must be a JSON object.");
  const clicks = pairs(raw.clicks, "clicks", "do", "see");
  if (clicks.length > MOST_CLICKS) {
    throw new Error(`The notes have ${clicks.length} things to click; ${MOST_CLICKS} is the most.`);
  }
  if (raw.pick !== undefined && !isText(raw.pick)) {
    throw new Error('The notes\' "pick" must be a sentence.');
  }
  return {
    changed: texts(raw.changed, "changed"),
    clicks,
    pictures: pairs(raw.pictures, "pictures", "file", "shows"),
    unproven: texts(raw.unproven, "unproven"),
    pick: raw.pick ?? null,
  };
}

export const readNotes = async (file: string | undefined): Promise<Notes> =>
  file === undefined ? NO_NOTES : parseNotes(await readFile(file, "utf8"));
