// Tells a JavaScript or TypeScript file's words, signs, texts and patterns apart, and its brackets' two
// halves, for test-syntax.ts. The engine brings no package, so no parser: this is all of one it needs.

export interface Token {
  kind: "name" | "text" | "number" | "pattern" | "sign";
  text: string;
  /** The line it starts on, and the one it ends on. */
  line: number;
  last: number;
  /** For a bracket, where its other half is. */
  pair?: number;
  /** The innermost open bracket it is in; -1 for none. */
  within: number;
}

const SPACE = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y;
const WORDS: [Token["kind"], RegExp][] = [
  ["name", /[\p{L}_$][\p{L}\p{N}_$]*/uy],
  ["number", /\d[\w.]*/y],
  ["text", /"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/y],
];
const PATTERN = /\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
/** Words after which a `/` starts a pattern. */
const BEFORE_VALUE = /^(?:return|typeof|case|do|else|in|of|void|delete|await|yield|new)$/;
const OPENS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

const lines = (text: string) => text.split("\n").length - 1;

function found(pattern: RegExp, source: string, at: number): string {
  pattern.lastIndex = at;
  return pattern.exec(source)?.[0] ?? "";
}

class Reading {
  readonly tokens: Token[] = [];
  readonly #open: number[] = [];
  readonly #source: string;
  #line = 1;
  at: number;

  constructor(source: string, at: number) {
    this.#source = source;
    this.at = at;
  }

  /** Reads on to the end, or, inside a template, to the `}` that closes its `${`. */
  toEnd(inside: boolean): this {
    while (this.at < this.#source.length) {
      const space = found(SPACE, this.#source, this.at);
      this.at += space.length;
      this.#line += lines(space);
      const next = this.#source[this.at];
      if (next === undefined || (inside && next === "}" && !this.#open.length)) break;
      this.#put(...this.#next(next));
    }
    return this;
  }

  #next(first: string): [Token["kind"], string] {
    for (const [kind, pattern] of WORDS) {
      const text = found(pattern, this.#source, this.at);
      if (text) return [kind, text];
    }
    const end = first === "`" ? templateEnd(this.#source, this.at) : -1;
    if (end > 0) return ["text", this.#source.slice(this.at, end)];
    const pattern =
      first === "/" && this.#startsPattern() ? found(PATTERN, this.#source, this.at) : "";
    return pattern ? ["pattern", pattern] : ["sign", first];
  }

  #put(kind: Token["kind"], text: string): void {
    const at = this.tokens.length;
    const opens = kind === "sign" ? OPENS[text] : undefined;
    const from = opens && this.#open.findLast((one) => this.tokens[one]?.text === opens);
    const its = typeof from === "number" ? this.tokens[from] : undefined;
    // One that was never closed inside it is passed over.
    if (its && typeof from === "number") {
      its.pair = at;
      this.#open.length = this.#open.lastIndexOf(from);
    }
    const last = this.#line + lines(text);
    const pair = typeof from === "number" ? { pair: from } : {};
    this.tokens.push({
      ...{ kind, text, line: this.#line, last, within: this.#open.at(-1) ?? -1 },
      ...pair,
    });
    if (kind === "sign" && Object.values(OPENS).includes(text)) this.#open.push(at);
    this.#line = last;
    this.at += text.length;
  }

  /** Whether a `/` here starts a pattern, and is no division. */
  #startsPattern(): boolean {
    const last = this.tokens.at(-1);
    if (last?.kind === "name") return BEFORE_VALUE.test(last.text);
    if (last?.kind !== "sign") return !last;
    if (last.text === "}") return last.line !== this.#line;
    if (last.text !== ")") return last.text !== "]";
    return /^(?:if|while|for)$/.test(this.tokens[(last.pair ?? 0) - 1]?.text ?? "");
  }
}

/** Where the template that starts at `at` ends; -1 when it never does. */
function templateEnd(source: string, at: number): number {
  for (let i = at + 1; i < source.length; i += 1) {
    if (source[i] === "\\") i += 1;
    else if (source[i] === "`") return i + 1;
    else if (source.startsWith("${", i)) i = new Reading(source, i + 2).toEnd(true).at;
  }
  return -1;
}

export const tokensOf = (source: string): Token[] => new Reading(source, 0).toEnd(false).tokens;
