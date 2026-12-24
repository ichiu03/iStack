// What gets looser in a workflow, in the rules agents read, and in the code of a check.
import { apart, type Changed, GONE, type Looser, paired } from "./loosened-diff.ts";
import { listLooser, numberLooser, settingsOf } from "./loosened-settings.ts";

const STEP = /^(?:- )?([\w-]+):\s*(.*)$/;
const keyOf = (line: string) => STEP.exec(line)?.[1];
const saidBy = (line: string) => STEP.exec(line)?.[2] ?? line;

/** A step that passes whatever happens. */
const CANT_FAIL =
  /\bcontinue-on-error:\s*(?!false\b)|\|\|\s*(?:true|:|exit 0|echo)(?=\W|$)|;\s*(?:true|exit 0)\s*$|^set \+e|^exit 0$|--passWithNoTests|--if-present/;
/** What keeps a job or a step from running, but for one that runs whatever happened before it. */
const MAY_NOT_RUN =
  /^(?:- )?(?:if:\s*(?!.*(?:always\(\)|!\s*cancelled\(\)))|(?:paths|branches|tags)(?:-ignore)?:|types:)/;
/** How a step is called, how long it may take and which copy of an action it uses. */
const NEUTRAL =
  /^(?:name|timeout-minutes|runs-on|fetch-depth|group|cancel-in-progress|retention-days)$/;
const FRAME = /^(?:- )?(?:steps|with|run|env|jobs|strategy|matrix):\s*\|?-?$/;
const action = (line: string) => saidBy(line).split("@")[0];

const looseStep = (line: string) => CANT_FAIL.test(line) || MAY_NOT_RUN.test(line);

function stepLooser(was: string, is: string): Looser[] {
  const [key = "", before, after] = [keyOf(was), saidBy(was), saidBy(is)];
  if (NEUTRAL.test(key) || (key === "uses" && action(was) === action(is))) return [];
  if (before.startsWith("[") && after.startsWith("[")) return listLooser(key, before, after);
  if (looseStep(was) && !looseStep(is)) return [];
  const commands = after.split(" && ");
  const kept = before.split(" && ").every((one) => commands.includes(one));
  return kept && !looseStep(is) ? [] : [{ before: was, after: is }];
}

export function workflowLooser({ blocks, put }: Changed): Looser[] {
  return blocks.flatMap((block) => {
    const { cut, put: now } = apart(block);
    const { pairs, lost, added } = paired(
      cut.filter((line) => !put.has(line)),
      now,
      (a, b) => keyOf(a) !== undefined && keyOf(a) === keyOf(b),
    );
    const gone = lost.filter((line) => !NEUTRAL.test(keyOf(line) ?? "") && !FRAME.test(line));
    return [
      ...pairs.flatMap(([was, is]) => stepLooser(was, is)),
      ...gone.filter((line) => !looseStep(line)).map((before) => ({ before, after: GONE })),
      ...added.filter(looseStep).map((after) => ({
        before: CANT_FAIL.test(after) ? "can fail" : "always runs",
        after,
      })),
    ];
  });
}

const FIRM = /\b(?:never|must|only|always|don't|not|can't|cannot|every|needs?|required?|stop)\b/gi;
const firm = (lines: string[]) => lines.join(" ").match(FIRM)?.length ?? 0;

/** Rules in prose: fewer words that forbid or require. */
export function rulesLooser({ blocks }: Changed): Looser[] {
  return blocks.flatMap((block) => {
    const { cut, put } = apart(block);
    if (firm(cut) <= firm(put)) return [];
    return [{ before: cut.join(" "), after: put.join(" ") || GONE }];
  });
}

const DIGITS = /(?<![\w$])-?\d[\d_]*(?:\.\d+)?(?![\w$])/g;
/** A line that is only an item of a list: a pattern or a text. */
const ITEM = /^(?:\/.+\/[a-z]*|"[^"]*"|\[["/].*\])$/;
const words = (line: string): string[] => line.match(/\w+/g) ?? [];

/** The same line with another number in it. */
function numbersLooser(file: string, was: string, is: string): Looser[] {
  const [setting] = settingsOf(was);
  const [from = "", more] = was.match(DIGITS) ?? [];
  const [to = ""] = is.match(DIGITS) ?? [];
  if (more || !setting) return [{ before: was, after: is }];
  return numberLooser(file, setting.name, from, to)
    ? [{ part: setting.name, before: from, after: to }]
    : [];
}

/** The numbers and the lists in a check's code. What its logic does is for whoever reviews it. */
export function codeLooser({ file, blocks, put }: Changed): Looser[] {
  return blocks.flatMap((block) => {
    const { cut, put: now } = apart(block);
    const numbers = paired(cut, now, (a, b) => a.replace(DIGITS, "#") === b.replace(DIGITS, "#"));
    const isItem = (line: string) => ITEM.test(line);
    const lists = paired(
      numbers.lost.filter((line) => isItem(line) && !put.has(line)),
      numbers.added.filter(isItem),
      (a, b) => words(a).every((word) => words(b).includes(word)),
    );
    return [
      ...numbers.pairs.flatMap(([was, is]) => numbersLooser(file, was, is)),
      ...lists.lost.map((before) => ({ before, after: GONE })),
    ];
  });
}

/** The comments that silence a check, by whose they are. */
const SILENCERS: [RegExp, string][] = [
  [/biome-ignore(?!-end)|eslint-disable|prettier-ignore/, "the code style check"],
  [/@ts-(?:nocheck|ignore|expect-error)/, "the type check"],
  [/jscpd:ignore(?!-end)/, "the duplicate code check"],
  [/(?:v8|c8|istanbul) ignore/, "the coverage check"],
  [/shellcheck disable/, "the shell script check"],
];
const COMMENT = /^(?:[^"'`]|"[^"]*"|'[^']*'|`[^`]*`)*?(\/\/|\/\*|#|<!--)(.*)$/;

const silencerIn = (line: string) => {
  const [, mark, words = ""] = COMMENT.exec(line) ?? [];
  const check = SILENCERS.find(([pattern]) => pattern.test(words))?.[1];
  return check ? [{ check, words: `${mark}${words}`.trim() }] : [];
};

/** The comments in any file that newly silence a check. */
export function silenced({ blocks }: Pick<Changed, "blocks">): Looser[] {
  const all = (side: "cut" | "put") => blocks.flatMap((block) => block[side].flatMap(silencerIn));
  const { added } = paired(all("cut"), all("put"), (a, b) => a.words === b.words);
  return added.map(({ check, words: after }) => ({ check, before: "looks at every line", after }));
}
