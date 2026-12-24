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
  const isOwn = (line: string) => {
    const said = bare(line);
    return whole.some((one) => said.includes(one)) || parts(said).some((one) => quoted.has(one));
  };
  return (text) => {
    const kept = text.split("\n").map((line) => (isOwn(line) ? LEFT_OUT : line));
    return kept.filter((line, at) => line !== LEFT_OUT || kept[at - 1] !== LEFT_OUT).join("\n");
  };
}
