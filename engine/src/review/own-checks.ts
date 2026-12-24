// Keeps the fresh agent's own check code from whoever wrote the change (fresh-agent.ts): a builder who
// has seen a check can shape code to it. Everything of a review that leaves the engine (the PR's
// comment, the store, a fix's brief, an error) goes through `hidden` first, before anything is cut.
// What a check feeds the change, or expects of it, isn't its code: a builder must hear that.

const LEFT_OUT = "(left out: the check's own code)";
/** Shorter lines say nothing of a check: a brace, `});`. */
const SHORTEST = 8;
/** So many letters shared with a line of code, with some of code's own signs in them, are a quote. */
const PART = 16;

/** Signs of code, which words rarely hold. */
const SIGN = /[=;{}()<>[\]|&$]/;
const KEYWORD = /^\s*(?:import|export|return|throw|await|from|def|print|echo)\b/;
/** A text in the code, but for one with code in it (`${...}`). */
const LITERAL = /(["'`])((?:\\.|(?!\1|\$\{).)*)\1/g;

const PROGRAM = /(?:^|\/)[^./]+$|\.(?:[cm]?[jt]sx?|sh|bash|zsh|py|rb|pl|applescript|scpt|swift)$/i;
/** Whether a file of the agent's own holds code: a page or a list it feeds the change doesn't. */
export const isProgram = (path: string) => PROGRAM.test(path);

const INLINE =
  /(?:^|\s)(?:-p?e|-p|-c|--eval|--print)(?:\s+|=)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']+)/g;
/** A text handed to a program as if it had been typed: `node - <<< "code"`. */
const TYPED = /<<<\s*("(?:[^"\\]|\\.)*"|'[^']*'|[^\s"']+)/g;
/** The code in a shell command: typed after its first line or `<<<`, and any given to `-e` or `-p`. */
export const codeIn = (command: string): string[] => [
  command.split("\n").slice(1).join("\n"),
  ...[INLINE, TYPED]
    .flatMap((how) => [...command.matchAll(how)])
    .map(([, code = ""]) => code.replace(/^(["'])([\s\S]*)\1$/, "$2")),
];

/** `node` or `pnpm`, then plain words; and, once one of them names a version, quoted ones too. */
const PLAIN =
  /^(?:node|pnpm)(?: +[\w@%+,./:=-]+)*?(?: +[\w@%+,./:=-]*\b(?:before|after)\b[\w@%+,./:=-]*(?: +(?:[\w@%+,./:=-]+|'[^'\n]*'|"[^"$`\\\n]*"))*)?$/;
/**
 * Whether a command can be shown to whoever wrote the change: a run of a file, with what it was given,
 * and no code of the agent's own in it. A shell has more ways to hold some than can be listed.
 */
export const isShowable = (command: string) =>
  PLAIN.test(command.trim()) &&
  !/\bdata:/i.test(command) &&
  codeIn(command).every((code) => code === "");

/**
 * Letters enough without a space to be something encoded, such as a check the change's code printed so
 * that its words aren't known (base64, hex). A commit's or a file's own hash is shorter.
 */
const ENCODED = /[\w+/=-]{65,}/;
/** A text without its lines that may hold something encoded. */
export const withoutEncoded = (text: string) =>
  text
    .split("\n")
    .map((line) =>
      ENCODED.test(line) ? "(left out: a long run of letters without a space)" : line,
    )
    .join("\n");

/** Text as compared: no spacing, quotes or backslashes, which quoting and JSON change. */
const bare = (text: string) => text.replace(/[\s\\"'`]+/g, "");

/** Every run of PART letters in `line` that holds a sign of code. */
const parts = (line: string) =>
  Array.from({ length: Math.max(0, line.length - PART + 1) }, (_, at) =>
    line.slice(at, at + PART),
  ).filter((part) => SIGN.test(part));

const NAME_OUT = "(a name in the check)";
const REMARK = /^\s*(?:\/\/+|\/\*+|\*+|#+)\s*(.*?)\s*(?:\*+\/)?\s*$/;
const REMARK_SIGNS = ["//", "/*", "*", "#"];
/** Letters of a remark's start that, after its sign, are a quote of it. */
const REMARK_START = 8;
/** Words of a remark that are a quote of it with no sign: fewer are only words. */
const REMARK_WORDS = 5;
const IMPORT = /^\s*import\b[^"']*/gm;
/** A name standing for itself: no field of something it read, which whoever wrote the change must hear. */
const NAME = /(?<![.\w$])[A-Za-z_$][\w$]*(?!\s*:|[\w$])/g;
/** What tells a name in code from a word: `zebraPage`, `zebra_page`. */
const IS_NAMED = /[a-z\d][A-Z]|[^\W_]_[^\W_]/;

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const remarksIn = (code: string[]) =>
  code.flatMap((text) => text.split("\n")).flatMap((line) => REMARK.exec(line)?.[1] ?? []);

/** What the code calls things: names of its own, not one it imports or that every program has. */
function namesIn(code: string[]): string[] {
  const texts = code.map((text) =>
    text
      .split("\n")
      .filter((line) => !REMARK.test(line))
      .join("\n"),
  );
  const own = texts.flatMap((text) => text.replace(LITERAL, "").match(NAME) ?? []);
  const imported = new Set(
    texts
      .join("\n")
      .match(IMPORT)
      ?.flatMap((one) => one.match(NAME) ?? []),
  );
  return own.filter((name) => IS_NAMED.test(name) && !imported.has(name) && !(name in globalThis));
}

/**
 * A function that takes out of a text what an agent may say of its checks in passing: a name in one, a
 * remark, the name of one of its `files`. Not what `known` holds, all of which its reader has already:
 * the ticket, the change, and what each check does in words.
 */
export function withoutTraces(code: string[], files: string[], known: string) {
  const all = known.replace(/\s+/g, " ");
  const isOwn = (text: string) => !new RegExp(`(?<![\\w$])${literal(text)}(?![\\w$])`).test(all);
  const words = [...new Set(remarksIn(code))]
    .map((text) => text.split(/\s+/))
    .filter((one) => one.length >= REMARK_WORDS && isOwn(one.join(" ")));
  const names = [...new Set(namesIn(code))].filter(isOwn);
  // One in a path is a file of the version's, whatever the check's own is called.
  const own = [
    ...[...new Set(files)].filter(isOwn).map((name) => `(?<![\\w$./-])${literal(name)}`),
    ...names.map((name) => `(?<![\\w$/])${literal(name)}(?!/)`),
  ];
  const remarks = words.map((one) => new RegExp(one.map(literal).join("\\s+"), "g"));
  const named = own.length ? new RegExp(`(?:${own.join("|")})(?![\\w$])`, "g") : null;
  return (text: string) => {
    const quiet = remarks.reduce((said, remark) => said.replace(remark, LEFT_OUT), text);
    return named ? quiet.replace(named, NAME_OUT) : quiet;
  };
}

/** Whether a line is code, and no text or remark alone. */
const isCode = (line: string) => SIGN.test(line.replace(LITERAL, "")) || KEYWORD.test(line);

/** Every quote of the code of one program: runs of PART letters, also over the end of a line. */
function quotesOf(code: string): string[] {
  const lines = code.split("\n");
  const blocks = lines.map((line) => (isCode(line) ? bare(line) : "\n")).join("");
  const texts = lines.flatMap((line) => [...line.matchAll(LITERAL)].map(([, , text = ""]) => text));
  const said = new Set(texts.flatMap((text) => parts(bare(text))));
  return blocks
    .split("\n")
    .flatMap(parts)
    .filter((part) => !said.has(part));
}

/** A text's letters as compared, all on one line, with the line each is on. */
function onOneLine(lines: string[]) {
  const all = lines.map(bare);
  return {
    letters: all.join(""),
    at: all.flatMap((line, n) => Array<number>(line.length).fill(n)),
  };
}

/** Every place where `one` starts in `text`. */
function places(text: string, one: string): number[] {
  const found: number[] = [];
  for (let at = text.indexOf(one); at !== -1; at = text.indexOf(one, at + 1)) found.push(at);
  return found;
}

/**
 * A function that takes every line that quotes `code`, whole or in part, out of a text; also a quote
 * broken over several lines, with all of those.
 */
export function hidden(code: string[]): (text: string) => string {
  const lines = [...new Set(code.flatMap((text) => text.split("\n")))];
  const whole = lines
    .filter(isCode)
    .map(bare)
    .filter(({ length }) => length >= SHORTEST);
  const starts = remarksIn(code)
    .map((text) => bare(text).slice(0, PART))
    .filter(({ length }) => length >= REMARK_START)
    .flatMap((one) => REMARK_SIGNS.map((sign) => `${sign}${one}`));
  const quotes = [...new Set([...whole, ...starts])];
  const quoted = new Set(code.flatMap(quotesOf));
  return (text) => {
    const said = text.split("\n");
    const { letters, at } = onOneLine(said);
    const own = new Set<number>();
    const leaveOut = (from: number, length: number) => {
      for (let n = at[from] ?? 0; n <= (at[from + length - 1] ?? -1); n += 1) own.add(n);
    };
    for (const one of quotes) for (const from of places(letters, one)) leaveOut(from, one.length);
    for (let from = 0; from <= letters.length - PART; from += 1)
      if (quoted.has(letters.slice(from, from + PART))) leaveOut(from, PART);
    const kept = said.map((line, n) => (own.has(n) ? LEFT_OUT : line));
    return kept.filter((line, n) => line !== LEFT_OUT || kept[n - 1] !== LEFT_OUT).join("\n");
  };
}

/** Where Node says a program stopped: a place, a line of its code, and a caret under it. */
const STOPPED = /^(?:.*:\d+)\n(?:.*\n){0,2}? *\^+ *$/gm;
const NODES_NAME = /^Node\.js v\d.*$/m;
/** An error with where it was thrown, and what Node adds of it: a check's own `actual` and `expected`. */
const THROWN =
  /^(?:.*(?:Error|Exception)\b.*\n(?:(?!.*(?:Error|Exception)\b| +at ).*\n){0,40}?|[\w$.]+: .*\n)(?: +at .*(?:\n|$))+(?:(?<=\{\n)[\s\S]*?^\}$)?/gm;
const CRASHED = "(left out: how a check of its own crashed)";

/** The spans of a text that are an uncaught error as Node prints it, or an error printed whole. */
function crashesIn(text: string): [number, number][] {
  const stops = [...text.matchAll(STOPPED)].map(({ index }) => index);
  const uncaught = stops.map((from, n): [number, number] => {
    const next = stops[n + 1] ?? text.length;
    const end = NODES_NAME.exec(text.slice(from, next));
    return [from, end ? from + end.index + end[0].length : next];
  });
  const thrown = [...text.matchAll(THROWN)].map(({ index, 0: all }): [number, number] => [
    index,
    index + all.trimEnd().length,
  ]);
  const isIn = ([from]: [number, number]) => uncaught.some(([a, b]) => a <= from && from < b);
  return [...uncaught, ...thrown.filter((one) => !isIn(one))];
}

/**
 * A function that takes out of a text how a program of the agent's own crashed: Node prints what was
 * wanted, and where. How the change itself did stays: what names a file of `theirs`, and none of `own`.
 */
export function withoutCrashes(own: string[], theirs: string[]) {
  const names = (text: string, folders: string[]) => folders.some((one) => text.includes(one));
  return (text: string) =>
    crashesIn(text)
      .toSorted(([a], [b]) => b - a)
      .reduce((left, [from, to]) => {
        const crash = left.slice(from, to);
        const isTheirs = names(crash, theirs) && !names(crash, own);
        return isTheirs ? left : `${left.slice(0, from)}${CRASHED}${left.slice(to)}`;
      }, text);
}
