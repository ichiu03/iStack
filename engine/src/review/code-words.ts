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

/** A comment or text that never ends goes to the end of the file, or of its line, so nothing is read twice. */
const SPACE = /(?:\s+|\/\/[^\n]*|\/\*(?:[\s\S]*?\*\/|[\s\S]*))+/y;
const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
const NUMBER = /\d[\w.]*/y;
const TEXT = /"(?:[^"\\\n]|\\[\s\S])*"|'(?:[^'\\\n]|\\[\s\S])*'/y;
const PATTERN = /\/(?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/[a-z]*/y;
/** What a template says up to its end or its next `${`. */
const SAID = /(?:[^`\\$]+|\\[\s\S]|\$(?!\{))*/y;
/** Words after which a `/` starts a pattern. */
const BEFORE_VALUE = /^(?:return|typeof|case|do|else|in|of|void|delete|await|yield|new)$/;
const OPENS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** How often a line may start a text or a pattern that doesn't end there: each is read to its end. */
const MOST_UNENDED = 20;

/** A file this can't tell the words of. */
export class Unreadable extends Error {}

const lines = (text: string) => text.split("\n").length - 1;

/** The brackets open in the file, or in one `${...}` of a template. */
class Open {
  readonly all: number[] = [];
  readonly #signs: string[] = [];
  readonly #count = new Map<string, number>();
  /** Where the template that holds it started, for one in a template. */
  readonly template: { at: number; line: number; token: number } | undefined;

  constructor(template?: Open["template"]) {
    this.template = template;
  }

  add(at: number, sign: string): void {
    this.all.push(at);
    this.#signs.push(sign);
    this.#count.set(sign, (this.#count.get(sign) ?? 0) + 1);
  }

  /** Takes out the innermost `sign`, with what was never closed inside it. */
  close(sign: string): number | undefined {
    if (!this.#count.get(sign)) return undefined;
    for (;;) {
      const [at, one = ""] = [this.all.pop(), this.#signs.pop()];
      this.#count.set(one, (this.#count.get(one) ?? 1) - 1);
      if (one === sign) return at;
    }
  }
}

/** Reads a file once, from its start to its end. */
class Reading {
  readonly tokens: Token[] = [];
  readonly #source: string;
  /** The file, then each `${` that is open. */
  readonly #within = [new Open()];
  #line = 1;
  #unended = { line: 0, times: 0 };
  #at = 0;

  /** All of it; or, `inside` a template, up to the `}` that closes its `${`. */
  constructor(source: string, inside: boolean) {
    this.#source = source;
    for (;;) {
      this.#line += lines(this.#take(SPACE));
      const next = source[this.#at];
      if (next === undefined || (inside && this.#closes(next) && !this.#inner().template)) break;
      this.#one(next);
    }
    if (this.#within.length > 1) throw new Unreadable("a template that never ends");
  }

  #inner = () => this.#within.at(-1) as Open;

  /** Whether what comes next is a `}` that no bracket here opened. */
  #closes = (next: string) => next === "}" && !this.#inner().all.length;

  #one(next: string): void {
    const { template } = this.#inner();
    if (next === "`") this.#template({ at: this.#at, line: this.#line, token: this.tokens.length });
    else if (template && this.#closes(next)) {
      this.#within.pop();
      this.#template(template);
    } else this.#put(...this.#next(next));
  }

  /** What `pattern` finds here, now read. */
  #take(pattern: RegExp): string {
    pattern.lastIndex = this.#at;
    const text = pattern.exec(this.#source)?.[0] ?? "";
    this.#at += text.length;
    return text;
  }

  /** As #take, for what has to end on its line. */
  #takeWhole(pattern: RegExp): string {
    if (this.#unended.line !== this.#line) this.#unended = { line: this.#line, times: 0 };
    if (this.#unended.times === MOST_UNENDED) return "";
    const text = this.#take(pattern);
    if (!text) this.#unended.times += 1;
    return text;
  }

  #next(first: string): [Token["kind"], string] {
    const name = this.#take(NAME);
    if (name) return ["name", name];
    const number = this.#take(NUMBER);
    if (number) return ["number", number];
    const text = /["']/.test(first) ? this.#takeWhole(TEXT) : "";
    if (text) return ["text", text];
    const pattern = first === "/" && this.#startsPattern() ? this.#takeWhole(PATTERN) : "";
    if (pattern) return ["pattern", pattern];
    this.#at += 1;
    return ["sign", first];
  }

  /** On with a template, past its "`" or the `}` of its last `${`: to its next one, or its end. */
  #template(from: NonNullable<Open["template"]>): void {
    this.#at += 1;
    this.#line += lines(this.#take(SAID));
    if (this.#source.startsWith("${", this.#at)) {
      this.#at += 2;
      this.#within.push(new Open(from));
      return;
    }
    if (this.#source[this.#at] !== "`") throw new Unreadable("a template that never ends");
    this.#at += 1;
    // It is one text, whatever it holds.
    this.tokens.length = from.token;
    const text = this.#source.slice(from.at, this.#at);
    const within = this.#inner().all.at(-1) ?? -1;
    this.tokens.push({ kind: "text", text, line: from.line, last: this.#line, within });
  }

  #put(kind: Token["kind"], text: string): void {
    const at = this.tokens.length;
    const inner = this.#inner();
    const opens = kind === "sign" ? OPENS[text] : undefined;
    const pair = opens && inner.close(opens);
    const its = typeof pair === "number" ? this.tokens[pair] : undefined;
    if (its) its.pair = at;
    const last = this.#line + lines(text);
    this.tokens.push({
      ...{ kind, text, line: this.#line, last, within: inner.all.at(-1) ?? -1 },
      ...(typeof pair === "number" && { pair }),
    });
    if (kind === "sign" && /^[([{]$/.test(text)) inner.add(at, text);
    this.#line = last;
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

/** Throws (`Unreadable`) for a file with a template that never ends, to this reader at least. */
export const tokensOf = (source: string, inside = false): Token[] =>
  new Reading(source, inside).tokens;
