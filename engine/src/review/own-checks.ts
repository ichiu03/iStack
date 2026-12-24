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

/** A function that takes every line that quotes `code`, whole or in part, out of a text. */
export function hidden(code: string[]): (text: string) => string {
  const lines = [...new Set(code.flatMap((text) => text.split("\n")))];
  const isCode = (line: string) => SIGN.test(line.replace(LITERAL, "")) || KEYWORD.test(line);
  const whole = [...new Set(lines.filter(isCode).map(bare))].filter(
    ({ length }) => length >= SHORTEST,
  );
  const quoted = new Set(whole.flatMap(parts));
  for (const line of lines)
    for (const [, , text = ""] of line.matchAll(LITERAL))
      for (const part of parts(bare(text))) quoted.delete(part);
  const starts = [...new Set(remarksIn(code).map((text) => bare(text).slice(0, PART)))].filter(
    ({ length }) => length >= REMARK_START,
  );
  const isOwn = (line: string) => {
    const said = bare(line);
    if (starts.some((one) => REMARK_SIGNS.some((sign) => said.includes(`${sign}${one}`))))
      return true;
    return whole.some((one) => said.includes(one)) || parts(said).some((one) => quoted.has(one));
  };
  return (text) => {
    const kept = text.split("\n").map((line) => (isOwn(line) ? LEFT_OUT : line));
    return kept.filter((line, at) => line !== LEFT_OUT || kept[at - 1] !== LEFT_OUT).join("\n");
  };
}
