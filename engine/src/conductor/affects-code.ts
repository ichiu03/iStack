// What a script uses, read from its own words (review/code-words.ts), for affects.ts. It says so only when
// every way it has to reach another file is written out in it. Anything else, from a name built as it runs
// to a sign that can't be read, makes it one nobody can tell of (`sure` is false): there is no list of what
// is suspicious here, only of what is known to reach nothing.
import { type Token, tokensOf, Unreadable } from "../review/code-words.ts";

/** A file asked for by its name in full: as a module, by its address from the script, or from the repo's top. */
export interface Load {
  name: string;
  how: "module" | "url" | "file";
  /** Only its types are used, so nothing of it runs. */
  types?: boolean;
}

export interface Script {
  /** Whether `loads` and `names` are all it can use. */
  sure: boolean;
  loads: Load[];
  /** What its texts say, which may name files and folders. */
  names: string[];
  /** Its types reach files that never name it. */
  ambient: boolean;
}

/** Parts of Node that open no file and start no program. All others may. */
const HARMLESS = new Set(
  `assert assert/strict async_hooks buffer crypto diagnostics_channel events os path path/posix path/win32
  perf_hooks querystring stream stream/promises stream/web string_decoder timers timers/promises tty url util
  util/types`.split(/\s+/),
);
const FILES = new Set(["fs", "fs/promises"]);
/** Those of `fs` that only read what their first argument names. */
const READS = new Set(
  `access accessSync existsSync lstat lstatSync readFile readFileSync readdir readdirSync stat
  statSync`.split(/\s+/),
);
/** Outside packages that open no file but those named in full. One that isn't here may open any. */
const PACKAGES = new Set(["vitest"]);
/** What Vitest's `vi` does without a file. */
const NO_FILE =
  /^(?:fn|spyOn|mocked|hoisted|setConfig|setSystemTime|stub(?:Env|Global)|waitFor|waitUntil|(?:use|clear|reset|restore|unstub|run|advance|get)\w+)$/;
/** Words by which code can be run, or a file opened, without an import. */
const REACHES = new Set(
  `eval Function WebAssembly Worker SharedWorker importScripts XMLHttpRequest Deno Bun createRequire
  toMatchFileSnapshot`.split(/\s+/),
);
const PROCESS = new Set(
  `argv env exit exitCode hrtime memoryUsage nextTick off on once pid platform stderr stdin stdout uptime
  version versions`.split(/\s+/),
);
const META = new Set(["dirname", "env", "filename", "main", "url"]);
const SIGNS = /^[()[\]{}<>.,;:?!=+\-*/%&|^~@#]$/;
/** Orders to TypeScript, a test runner or a compiler, in a comment. */
const ORDERS =
  /^[ \t]*\/\/\/[ \t]*<|@(?:jsx\w*|(?:vitest|jest)-environment|import)\b|@\w+[^\n]*\bimport\(/m;

const ESCAPE = /\\(?:u\{([\da-f]+)\}|u([\da-f]{4})|x([\da-f]{2})|(\r?\n)|(.))/gis;
const LETTERS: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v" };
/** What a text says, its quotes and escapes undone. */
const said = (text: string) =>
  text.slice(1, -1).replace(ESCAPE, (_, long, short, byte, line, letter) => {
    const code = long ?? short ?? byte;
    if (code) return String.fromCodePoint(Math.min(Number.parseInt(code, 16), 0x10ffff));
    return line ? "" : (LETTERS[letter] ?? letter);
  });

const isFiles = (name: string) => FILES.has(name.replace(/^node:/, ""));
const isBuilt = ({ text }: Token) => text.startsWith("`") && text.includes("${");

/** What a text names: all of it, or, of one that is built, the folders in it and how it ends. */
function named(token: Token): string[] {
  const text = said(token.text);
  if (!isBuilt(token)) return [text];
  const parts = text.split(/\$\{[^}]*\}/);
  const end = parts.pop() ?? "";
  return [...parts.map((one) => one.slice(0, one.lastIndexOf("/") + 1)), end];
}

const NOT_ESCAPED = /(?<=(?:^|[^\\])(?:\\\\)*)\$\{/g;

/** The words of the expressions in a text that is built, each up to its `}`. */
function inside({ text }: Token): Token[][] {
  return [...text.matchAll(NOT_ESCAPED)].map(({ index }) => tokensOf(text.slice(index + 2), true));
}

/** One run of words: a file's, or an expression's in a text. */
class Words {
  readonly loads: Load[] = [];
  readonly #tokens: Token[];
  /** What the file calls the parts of `fs` that it imports. */
  readonly #files: Set<string>;
  /** Where the words of its imports are. */
  readonly #imported = new Set<number>();
  sure = true;

  constructor(tokens: Token[], files: Set<string>) {
    this.#tokens = tokens;
    this.#files = files;
    tokens.forEach((one, at) => {
      if (one.kind === "pattern") this.#need(!/\b(?:import|require|export)\b/.test(one.text));
      if (one.kind === "sign") this.#sign(at);
      if (one.kind === "name") this.#word(at);
    });
  }

  #need(holds: boolean): void {
    this.sure &&= holds;
  }

  #text(at: number): string {
    const one = this.#tokens[at];
    return one && one.kind !== "text" ? one.text : "";
  }

  /** Nothing that isn't a sign of the language, no bracket left open, and no `</`, as in JSX. */
  #sign(at: number): void {
    const one = this.#tokens[at] as Token;
    const isBracket = /^[()[\]{}]$/.test(one.text);
    const next = this.#tokens[at + 1];
    this.#need(SIGNS.test(one.text) && (!isBracket || one.pair !== undefined));
    if (one.text === "<") this.#need(next?.kind !== "pattern" && next?.text !== "/");
    if (one.text === "/") this.#need(next?.text !== ">");
  }

  /** What is said in full by what stands alone at `at`; null for anything else. */
  #plain(at: number): string | null {
    const one = this.#tokens[at];
    if (one?.kind !== "text" || isBuilt(one)) return null;
    return /^[,)]$/.test(this.#text(at + 1)) ? said(one.text) : null;
  }

  /** A file asked for by the one plain text that the call at `open` is given first. */
  #loads(open: number, how: Load["how"]): void {
    const name = this.#text(open) === "(" ? this.#plain(open + 1) : null;
    this.#need(name !== null && !isFiles(name)); // `fs` itself, given to who knows what
    if (name !== null) this.loads.push({ name, how });
  }

  /** What is asked of each word by which a script reaches others. */
  readonly #asks: Record<string, (at: number) => void> = {
    import: (at) => this.#import(at),
    export: (at) => this.#from(at + (this.#text(at + 1) === "type" ? 2 : 1)),
    require: (at) => this.#loads(this.#member(at) === "resolve" ? at + 3 : at + 1, "module"),
    module: (at) => this.#need(this.#member(at) === "exports"),
    process: (at) => this.#need(PROCESS.has(this.#member(at))),
    globalThis: (at) => this.#need(this.#member(at) !== ""),
    vi: (at) => this.#mocks(at),
    URL: (at) => this.#address(at),
  };

  /** What is asked for of the word at `at`: `exports` of `module.exports`; "" for nothing. */
  #member(at: number): string {
    return this.#text(at + 1) === "." ? this.#text(at + 2) : "";
  }

  #word(at: number): void {
    const word = this.#text(at);
    const before = this.#text(at - 1);
    const isMember = before === "." && this.#text(at - 2) !== "."; // else what `...` spreads
    const isKey = this.#text(at + 1) === ":" && /^[{,]$/.test(before);
    if (isMember) this.#need(word !== "constructor");
    else if (REACHES.has(word)) this.#need(false);
    else if (this.#files.has(word)) this.#reads(at);
    else if (!isKey && Object.hasOwn(this.#asks, word)) this.#asks[word]?.(at);
  }

  #import(at: number): void {
    const next = this.#text(at + 1);
    if (next === "(") this.#loads(at + 1, "module");
    else if (next !== ".") this.#clause(at + 1);
    else if (this.#member(at + 2) === "resolve") this.#loads(at + 5, "module");
    else this.#need(this.#member(at) === "meta" && META.has(this.#member(at + 2)));
  }

  /** `import "./a.ts"`, `import a, { b as c } from "./a.ts"`: the first text after it, past any brackets. */
  #clause(at: number): void {
    let end = at;
    while (/^(?:[{,*]|[\p{L}_$][\p{L}\p{N}_$]*)$/u.test(this.#text(end)))
      end = (this.#tokens[end]?.pair ?? end) + 1;
    const from = this.#tokens[end];
    if (this.#text(end) === "=") return; // `import a = require("./a.ts")`: its `require` is read
    const isWhole = end === at || this.#text(end - 1) === "from";
    this.#need(from?.kind === "text" && isWhole);
    if (from?.kind !== "text") return;
    const name = said(from.text);
    const types = this.#text(at) === "type" && !/^(?:from|,)$/.test(this.#text(at + 1));
    this.loads.push({ name, how: "module", types });
    if (isFiles(name) && !types) this.#names(at, end - 1);
  }

  /** What the file calls the parts of `fs` that an import, from `at` to `end`, gives it to run. */
  #names(at: number, end: number): void {
    for (let i = at; i < end; i += 1) {
      this.#imported.add(i);
      if (this.#isGiven(i)) this.#files.add(this.#text(i));
    }
  }

  /** Whether the word at `at` of an import is what the file calls something it is given to run. */
  #isGiven(at: number): boolean {
    const isType = this.#text(at - 1) === "type" && /^[{,]$/.test(this.#text(at - 2));
    const isLast = /^(?:[,}]|from)$/.test(this.#text(at + 1));
    return this.#tokens[at]?.kind === "name" && isLast && !isType;
  }

  /** `export { a } from "./a.ts"`, `export * as a from "./a.ts"`. */
  #from(at: number): void {
    const open = this.#text(at);
    if (!/^[{*]$/.test(open)) return;
    let end = (this.#tokens[at]?.pair ?? at) + 1;
    if (this.#text(end) === "as") end += 2;
    const from = this.#text(end) === "from" ? this.#tokens[end + 1] : undefined;
    const name = from?.kind === "text" ? said(from.text) : null;
    this.#need(name === null ? open === "{" : !isFiles(name));
    if (name !== null) this.loads.push({ name, how: "module" });
  }

  /** A part of `fs`: only asked, by name, to read what it is told in full. */
  #reads(at: number): void {
    if (this.#imported.has(at)) return;
    let last = at;
    while (this.#text(last + 1) === ".") last += 2;
    this.#need(READS.has(this.#text(last)));
    const isAddress = this.#text(last + 2) === "new" && this.#text(last + 3) === "URL";
    if (!isAddress) this.#loads(last + 1, "file");
    const close = this.#tokens[last + 4]?.pair ?? 0; // `#address` reads what is in it
    if (isAddress) this.#need(this.#text(last + 1) === "(" && /^[,)]$/.test(this.#text(close + 1)));
  }

  /** `vi.mock("./a.ts")`. */
  #mocks(at: number): void {
    const does = this.#member(at);
    if (!does)
      this.#need(/^[,}]$/.test(this.#text(at + 1))); // imported
    else if (!NO_FILE.test(does)) this.#loads(at + 3, "module");
  }

  /** `new URL("./a.md", import.meta.url)`; one on a site is no file, whatever it is built of. */
  #address(at: number): void {
    if (this.#text(at - 1) !== "new") return;
    const base = this.#tokens[(this.#tokens[at + 1]?.pair ?? 0) - 1];
    const isOnSite = base?.kind === "text" && /^.https?:/.test(base.text);
    if (!isOnSite) this.#loads(at + 1, "url");
  }
}

const AMBIENT = /\bdeclare\s+(?:global|module|namespace)\b/;

/** What the script at `path` uses. */
export function readScript(path: string, source: string): Script {
  try {
    return whatItUses(path, source);
  } catch (error) {
    if (!(error instanceof Unreadable)) throw error;
    return { sure: false, loads: [], names: [], ambient: true };
  }
}

function whatItUses(path: string, source: string): Script {
  const text = source.replace(/^\uFEFF?(?:#!.*)?/, "");
  const all = [tokensOf(text)];
  for (const tokens of all) for (const one of tokens) if (isBuilt(one)) all.push(...inside(one));
  const files = new Set<string>();
  // Twice: an import may stand below what uses it.
  for (const tokens of all) new Words(tokens, files);
  const read = all.map((tokens) => new Words(tokens, files));
  const texts = all.flat().filter(({ kind }) => kind === "text");
  const isModule = all[0]?.some(
    ({ kind, text: word }) => kind === "name" && /^(?:im|ex)port$/.test(word),
  );
  return {
    sure: read.every(({ sure }) => sure) && !ORDERS.test(text),
    loads: read.flatMap(({ loads }) => loads),
    names: texts.flatMap(named).filter(Boolean),
    ambient: AMBIENT.test(text) || (/\.[cm]?ts$/i.test(path) && !isModule),
  };
}

/** Whether what an import of an outside name runs opens no file by itself. */
export const isHarmless = ({ name, types }: Load): boolean =>
  types || PACKAGES.has(name) || isFiles(name) || HARMLESS.has(name.replace(/^node:/, ""));

/** Whether a module's name is one of Node's own, whatever the repo's settings say. */
export const isNodes = (name: string): boolean =>
  /^node:/.test(name) || HARMLESS.has(name) || FILES.has(name);
