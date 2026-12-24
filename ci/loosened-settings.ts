// What gets looser in a file of settings: a limit, a rule that is turned off or taken out, a folder
// left out. Whatever can't be told to be stricter counts, but for settings no check goes by.
import {
  apart,
  type Block,
  bare,
  type Changed,
  GONE,
  type Looser,
  paired,
  UNSET,
} from "./loosened-diff.ts";

/** A setting of a line, by its name and those around it there: `S usd`. */
interface Setting {
  name: string;
  value: string;
}

const OPENS = /^\s*(?:- )?(?:export )?(?:const )?/;
/** A `}`, or a name with what it is given: nothing for one that opens an object or a list. */
const TOKEN =
  /\}|(?:"([^"]+)"|'([^']+)'|([\w$@/.-]+))\s*(?::|=(?![=>]))\s*(\{|"(?:[^"\\]|\\.)*"|\[[^\]]*\]?|[^,{}]*)/g;

/** The settings a line gives: `S: {minutes: 45, usd: 10}` has two. */
export function settingsOf(line: string): Setting[] {
  const found: Setting[] = [];
  const around: string[] = [];
  for (const [text, a, b, c, said = ""] of line.replace(OPENS, "").matchAll(TOKEN)) {
    const name = a ?? b ?? c ?? "";
    if (text === "}") around.pop();
    else if (said === "{") around.push(name);
    else found.push({ name: [...around, name].join(" "), value: said.trim().replace(/;$/, "") });
  }
  return found;
}

const last = (name: string) => name.split(" ").at(-1) ?? "";

/** Where a higher number lets more through. */
const LOOSER_UP =
  /complexity|threshold|mintokens|minlines|minutes|usd|cap|max|multiplier|retr|concurrency|attempts|rounds|limit|most|turns/i;
/** Where a lower one does: how much tests cover, and what the duplicate check gives up on. */
const LOOSER_DOWN =
  /^(?:lines|branches|functions|statements|maxLines|maxSize|min(?!Tokens|Lines)\w*)$/i;

/** Whether a number that changed is looser, for one whose name doesn't say which way that is, too. */
export function numberLooser(file: string, name: string, was: string, is: string): boolean {
  const [from, to] = [was, is].map((text) => Number(text.replaceAll("_", ""))) as [number, number];
  if (from === to) return false;
  if (file.endsWith("prices.yaml") || LOOSER_DOWN.test(last(name))) return to < from;
  return LOOSER_UP.test(last(name)) ? to > from : true;
}

const NUMBER = /^-?[\d_]+(?:\.\d+)?$/;
const LEVELS = ["off", "info", "warn", "error"];
const levelOf = (value: string) => LEVELS.indexOf(value.replaceAll(/["']/g, ""));
/** Settings that let something through while they are on. */
const LETS = /skip|allow|ignore|disable|passWithNoTests|unsafe/i;
/** Lists of what isn't looked at. */
const LEAVES_OUT = /ignore|exclude|skip|grepInvert|overrides/i;
/** No check goes by these. */
const NEUTRAL =
  /^(?:\$schema|name|description|version|status|author|license|main|type|packageManager|vendor|default|cheap|hard_design|strengths|cost_kind|lib|types|target|reporters?|checked|source|outputDir)$/;
const VERSION = /^"[\^~]?\d+\.\d+\.\d+[^"]*"$/;

/** Whether a setting that says something else now is looser; `was` is null for a new one. */
function valueLooser(name: string, was: string | null, is: string): boolean {
  if (levelOf(is) >= 0)
    return was === null ? levelOf(is) < 3 : levelOf(is) < levelOf(was) || levelOf(was) < 0;
  if (is === "true" || is === "false") return (is === "true") === LETS.test(last(name));
  if (was === null) return LEAVES_OUT.test(last(name));
  return true;
}

const items = (list: string) =>
  list
    .replace(/^\[|\]$/g, "")
    .split(",")
    .map((one) => one.trim())
    .filter(Boolean);

/** What a list lost, or gained of what isn't looked at. */
export function listLooser(name: string, was: string, is: string): Looser[] {
  const [old, now] = [items(was), items(is)];
  const more = now.filter((one) => !old.includes(one));
  const left = more.filter((one) => LEAVES_OUT.test(name) || /^["']?!/.test(one));
  const lost = LEAVES_OUT.test(name) ? [] : old.filter((one) => !now.includes(one));
  return [
    ...lost.map((before) => ({ part: name, before, after: GONE })),
    ...left.map((after) => ({ part: name, before: UNSET, after })),
  ];
}

function isLooser(file: string, name: string, was: string | null, is: string): boolean {
  if (!NUMBER.test(is) || (was !== null && !NUMBER.test(was))) return valueLooser(name, was, is);
  // A limit where there was none is stricter; another try for a check that fails isn't.
  return was === null ? /retr/i.test(name) && Number(is) > 0 : numberLooser(file, name, was, is);
}

/** One setting, before and after. */
function oneLooser(file: string, name: string, was: string | null, is: string): Looser[] {
  if (was === is || NEUTRAL.test(last(name)) || VERSION.test(is)) return [];
  if (was?.startsWith("[") && is.startsWith("[")) return listLooser(name, was, is);
  return isLooser(file, name, was, is) ? [{ part: name, before: was ?? UNSET, after: is }] : [];
}

/** The top-level key a line of a YAML file stands under, on the side of the change it is on. */
function sectionOf({ above, ...sides }: Block, side: "cut" | "put", line: string): string {
  const lines = sides[side];
  const upTo = lines.slice(0, lines.findIndex((one) => bare(one) === line) + 1).reverse();
  return [...upTo, ...above].map((one) => /^([\w-]+):/.exec(one)?.[1]).find(Boolean) ?? "";
}

/**
 * The settings of a line that a check goes by. In the agents' registry who gets which work isn't, nor
 * is an agent that is turned on or off; reviews are.
 */
function settingsAt(file: string, block: Block, side: "cut" | "put", line: string): Setting[] {
  const settings = settingsOf(line);
  if (!file.endsWith("agents.yaml")) return settings;
  const section = sectionOf(block, side, line);
  if (section === "routing") return [];
  return settings.flatMap(({ name, value }) => {
    if (name !== "enabled") return [{ name, value }];
    return section === "agents" ? [] : [{ name: `${section} enabled`.trim(), value }];
  });
}

/** The list a line that is only an item of one stands in. */
const listOf = ({ above }: Block) =>
  settingsOf(above.find((line) => /[[:]\s*$/.test(line)) ?? "")[0]?.name ?? "";

/** Lines that only open or close something, or bring code in. */
const FRAME = /^(?:[\s{}[\]();]*|import .*|export default .*[{(])$/;

const firstName = (line: string) => settingsOf(line)[0]?.name;

/** Whether a line that is gone, with none in its place, held something to anything. */
function held(file: string, line: string, block: Block): boolean {
  if (!settingsOf(line).length)
    return !FRAME.test(line) && !line.startsWith('"!') && !LEAVES_OUT.test(listOf(block));
  return settingsAt(file, block, "cut", line).some(({ name, value }) => says(name, value));
}

/** Whether a setting holds something to anything: one that is off, or that leaves out, doesn't. */
const says = (name: string, value: string) =>
  !NEUTRAL.test(last(name)) &&
  !VERSION.test(value) &&
  !(
    LEAVES_OUT.test(last(name)) ||
    (levelOf(value) >= 0 && levelOf(value) < 3) ||
    value === "false"
  ) &&
  !(value === "true" && LETS.test(last(name)));

/** A line that is new, in no other's place. */
function newLooser(file: string, line: string, block: Block): Looser[] {
  if (settingsOf(line).length) {
    const settings = settingsAt(file, block, "put", line);
    return settings.flatMap(({ name, value }) => oneLooser(file, name, null, value));
  }
  const leftOut = line.startsWith('"!') || (!FRAME.test(line) && LEAVES_OUT.test(listOf(block)));
  return leftOut ? [{ before: UNSET, after: line }] : [];
}

/** A line that says something else now. */
function changedLooser(file: string, block: Block, was: string, is: string): Looser[] {
  const old = settingsAt(file, block, "cut", was);
  const now = settingsAt(file, block, "put", is);
  const had = (name: string) => old.find((one) => one.name === name)?.value ?? null;
  const missing = old.filter(({ name }) => !now.some((one) => one.name === name));
  return [
    ...now.flatMap(({ name, value }) => oneLooser(file, name, had(name), value)),
    ...missing
      .filter(({ name, value }) => says(name, value))
      .map(({ name, value }) => ({ part: name, before: value, after: GONE })),
  ];
}

/** In these the same line means something else in another place. */
const BY_PLACE = /^\.istack\//;

export function settingsLooser({ file, blocks, put }: Changed): Looser[] {
  return blocks.flatMap((block) => {
    const lines = apart(block);
    const { pairs, lost, added } = paired(lines.cut, lines.put, (a, b) => {
      const name = firstName(a);
      return name !== undefined && name === firstName(b);
    });
    const gone = lost.filter((line) => BY_PLACE.test(file) || !put.has(line));
    return [
      ...pairs.flatMap(([was, is]) => changedLooser(file, block, was, is)),
      ...gone
        .filter((line) => held(file, line, block))
        .map((line) => ({
          before: line.replace(/^- /, ""),
          after: put.has(line) ? "gone from its place" : GONE,
        })),
      ...added.flatMap((line) => newLooser(file, line, block)),
    ];
  });
}

/** An ignore file: what it names, the checks skip. */
export function ignoreLooser({ blocks, put }: Changed): Looser[] {
  const skips = blocks.flatMap((block) => {
    const { cut, put: added } = apart(block);
    const backIn = cut.filter((line) => line.startsWith("!") && !put.has(line));
    return [
      ...added.filter((line) => !line.startsWith("!")),
      ...backIn.map((line) => line.slice(1)),
    ];
  });
  return skips.map((path) => ({ before: `looks at ${path}`, after: "skips it" }));
}
