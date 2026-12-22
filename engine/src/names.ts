// The names agents go by in the window (api.ts, NamesSetting): cleaning what the user typed, and
// picking one for an agent that starts work. Which are taken is conductor/name-rows.ts's to know.
import { MOST_NAMES, NAME_LENGTH } from "./api.ts";

/** What no name may hold: characters that show nothing, or turn the text around them. */
const INVISIBLE = /\p{Default_Ignorable_Code_Point}|\p{Cf}|\p{Co}|\p{Cn}|\p{Cs}|\u2800/gu;

/** The same name, whatever its case or width. */
const same = (name: string) => name.normalize("NFKC").toLowerCase();

/**
 * The names in what was typed, each on one line: no control or invisible characters, blanks or
 * repeats. A comma or a new line parts two names, as in the settings file.
 */
export function cleanNames(typed: string[]): string[] {
  const names = new Map<string, string>();
  for (const text of typed.flatMap((one) => one.split(/[,\r\n]/))) {
    const plain = text.replace(INVISIBLE, "").replace(/[\s\p{Cc}]+/gu, " ");
    const name = plain.normalize("NFC").trim();
    if (name && !names.has(same(name))) names.set(same(name), name);
  }
  return [...names.values()];
}

/** Why clean names can't be the list, in plain words; null when they can. */
export function faultOf(names: string[]): string | null {
  const long = names.find((name) => [...name].length > NAME_LENGTH);
  if (long) {
    const start = [...long].slice(0, NAME_LENGTH).join("");
    return `"${start}…" is too long: a name has at most ${NAME_LENGTH} characters`;
  }
  if (names.some((name) => same(name) === "alfred")) return "Alfred keeps his name to himself";
  if (names.length <= MOST_NAMES) return null;
  return `that makes ${names.length} names, and the list holds at most ${MOST_NAMES}`;
}

const anyOf = (names: string[]) => names[Math.floor(Math.random() * names.length)];

/**
 * A name at random from the list that nobody at work has (`taken`), one that hasn't been on the same
 * ticket (`past`) while there is one. With all taken, one with the lowest number that is free:
 * "Bob 2". Null when the list is empty.
 */
export function pickName(names: readonly string[], taken: string[], past: string[]): string | null {
  const [busy, before] = [new Set(taken.map(same)), new Set(past.map(same))];
  const free = names.filter((name) => !busy.has(same(name)));
  const fresh = anyOf(free.filter((name) => !before.has(same(name)))) ?? anyOf(free);
  if (fresh || !names.length) return fresh ?? null;
  for (let n = 2; ; n++) {
    const again = names.map((name) => `${name} ${n}`).filter((name) => !busy.has(same(name)));
    if (again.length) return anyOf(again) as string;
  }
}
