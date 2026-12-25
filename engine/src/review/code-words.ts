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
  /** For a template or an element: the words of the code in it, which are no others' here. */
  inside?: Token[];
}

/** A comment or text that never ends goes to the end of the file, or of its line, so nothing is read twice. */
const SPACE = /(?:\s+|\/\/[^\n\r\u2028\u2029]*|\/\*(?:[\s\S]*?\*\/|[\s\S]*))+/y;
const NAME = /[\p{L}_$][\p{L}\p{N}_$]*/uy;
/** A letter of a name by its number, as in `it.\u0073kip`: honest code spells its names out. */
const SPELLED = /\\u[\da-f{]/iy;
const NUMBER = /\d[\w.]*/y;
const TEXT = /"(?:[^"\\\n\r]|\\(?:\r\n|[\s\S]))*"|'(?:[^'\\\n\r]|\\(?:\r\n|[\s\S]))*'/y;
const PATTERN = /\/(?:[^/\\\n\r\u2028\u2029[]|\\.|\[(?:[^\]\\\n\r\u2028\u2029]|\\.)*\])+\/[a-z]*/y;
/** What a template says up to its end or its next `${`. */
const SAID = /(?:[^`\\$]+|\\[\s\S]|\$(?!\{))*/y;
/** Room between the signs of a tag. */
const GAP = String.raw`(?:\s|\/\/[^\n\r\u2028\u2029]*(?=[\n\r\u2028\u2029])|\/\*(?:[^*]|\*(?!\/))*\*\/)*`;
/** What starts as an element and is a type: `<T,>(`, `<T extends A>(`, `<T = A,>(`, `<T>(a: T) =>`. */
const TYPES = String.raw`(?:const\s+)?[\w$]+\s*(?:,|=|extends\s(?!\s*[=>/])|>\s*\([^<{}>]*=>)`;
/** Where an element of a page starts, after what a value can follow. */
const ELEMENT = new RegExp(String.raw`<${GAP}(?=>|(?!${TYPES})[\p{L}_$])`, "uy");
/** In its tags: names, signs and texts, which may go over lines and escape nothing; then what ends one. */
const IN_TAG = /(?:[^"'{}<>/]|"[^"]*"|'[^']*'|\/\/[^\n\r\u2028\u2029]*|\/\*[\s\S]*?\*\/|\/(?!>))*/y;
/** What a tag's name may be given, as in `<Select<Option> id="a">`. */
const GIVEN = String.raw`(?:<(?:[\w$\s.,|&[\]]|<[\w$\s.,|&[\]]*>)*>)?`;
const TAG = new RegExp(
  String.raw`(?<start><(?:\/(?!\/))?)${GAP}(?:(?<name>[\p{L}_$][\p{L}\p{N}_$.:\-]*)${GIVEN})?|(?<end>\/?>)`,
  "uy",
);
/** Between them: all but the start of a tag or a value, and the `>` and `}` that can't stand there. Those tell a type
 * (`<T>(a: T) => T`) from an element. */
const BETWEEN = /[^<{>}]*/y;
/** Words after which a value comes, so a `/` starts a pattern, and those of them that can be a name too. */
const BEFORE_VALUE =
  /^(?:return|throw|typeof|instanceof|case|do|else|in|of|void|delete|await|yield|new|default|break|continue|debugger)$/;
const ALSO_NAMES = /^(?:of|await|yield)$/;
const OPENS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
/** How often a line may start a text or a pattern that doesn't end there: each is read to its end. */
const MOST_UNENDED = 20;

/** A file this can't tell the words of. */
export class Unreadable extends Error {}

const lines = (text: string) => text.split(/\r\n|[\n\r\u2028\u2029]/).length - 1;

/** Whether a value comes next, or a sign that goes on with one; and whether that is sure. */
interface Coming {
  isValue: boolean;
  isSure: boolean;
}

/** A text with code in it, read as one word: a template, or an element of a page with all in it. */
interface Whole {
  at: number;
  line: number;
  token: number;
  /** For an element: the names of the tags open, and whether this is inside one's `<...>`. */
  element?: { open: string[]; tag: "none" | "in" };
}

/** The brackets open in the file, or in one `${...}` of a template or `{...}` of an element. */
class Open {
  readonly all: number[] = [];
  readonly #signs: string[] = [];
  readonly #count = new Map<string, number>();
  /** Where what holds it started, for one in a template or an element. */
  readonly whole: Whole | undefined;
  /** How many tokens there were before it. */
  readonly from: number;

  constructor(from = 0, whole?: Whole) {
    this.from = from;
    this.whole = whole;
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
  /** Whether `<` may start an element here, as in all but plain TypeScript. */
  readonly #hasElements: boolean;
  /** The file, then each `${` or element's `{` that is open. */
  readonly #within = [new Open()];
  #line = 1;
  #unended = { line: 0, times: 0 };
  #at = 0;
  /** Whether a `/` may have been taken for what it isn't, with other words after it. */
  #isInDoubt = false;

  constructor(source: string, hasElements: boolean) {
    this.#source = source;
    this.#hasElements = hasElements;
    for (;;) {
      this.#line += lines(this.#take(SPACE));
      const next = source[this.#at];
      if (next === undefined) break;
      const whole = this.#wholeAt(next);
      if (whole) this.#goOn(whole);
      else this.#put(...this.#next(next));
    }
    const { whole } = this.#inner();
    if (whole)
      throw new Unreadable(`${whole.element ? "an element" : "a template"} that never ends`);
    if (this.#isInDoubt) throw new Unreadable("what may be a pattern or a division");
  }

  #inner = () => this.#within.at(-1) as Open;

  /** The template or element that starts here, or that goes on here past its last value. */
  #wholeAt(next: string): Whole | undefined {
    const { whole, all } = this.#inner();
    const from = { at: this.#at, line: this.#line, token: this.tokens.length };
    if (next === "`") return from;
    if (next === "<" && this.#startsElement())
      return { ...from, element: { open: [], tag: "none" } };
    if (next !== "}" || !whole || all.length) return undefined;
    this.#within.pop();
    return whole;
  }

  /** What `pattern` finds here, now read. */
  #take(pattern: RegExp): string {
    pattern.lastIndex = this.#at;
    const text = pattern.exec(this.#source)?.[0] ?? "";
    this.#at += text.length;
    return text;
  }

  /** The named parts of what `pattern` finds here, now read. */
  #found(pattern: RegExp): Record<string, string | undefined> {
    pattern.lastIndex = this.#at;
    const found = pattern.exec(this.#source);
    this.#at += found?.[0].length ?? 0;
    return found?.groups ?? {};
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
    const pattern = first === "/" ? this.#pattern() : "";
    if (pattern) return ["pattern", pattern];
    if (this.#take(SPELLED)) throw new Unreadable("a name with a letter by its number");
    this.#at += 1;
    return ["sign", first];
  }

  /** On with a template or an element, from its start or from the `}` of its last value. */
  #goOn(from: Whole): void {
    if (from.element) this.#element(from, from.element);
    else this.#template(from);
  }

  /** Lets what is in its next `{...}` be read as code. */
  #open(from: Whole, sign: string): void {
    this.#at += sign.length;
    this.#within.push(new Open(this.tokens.length, from));
  }

  /** Makes one word of all of it. */
  #close(from: Whole, kind: Token["kind"]): void {
    const inside = this.tokens.splice(from.token);
    const text = this.#source.slice(from.at, this.#at);
    const within = this.#inner().all.at(-1) ?? -1;
    this.tokens.push({ kind, text, line: from.line, last: this.#line, within, inside });
  }

  /** To its next value, or its end: a value like a pattern, that says nothing of what it comes to. */
  #element(from: Whole, element: NonNullable<Whole["element"]>): void {
    if (this.#source[this.#at] === "}") this.#at += 1;
    do {
      this.#line += lines(this.#take(element.tag === "none" ? BETWEEN : IN_TAG));
      if (this.#source[this.#at] === "{") {
        this.#open(from, "{");
        return;
      }
      this.#sign(element);
    } while (element.open.length || element.tag !== "none");
    this.#close(from, "pattern");
  }

  /** Past where a tag starts or ends. */
  #sign(element: NonNullable<Whole["element"]>): void {
    const { start, name = "", end } = this.#found(TAG);
    if (!(element.tag === "none" ? start : end)) throw new Unreadable("an element that never ends");
    if (start === "<") element.open.push(name);
    if (start === "</" && element.open.pop() !== name)
      throw new Unreadable("an element that never ends");
    if (end === "/>") element.open.pop();
    element.tag = start ? "in" : "none";
  }

  /** Whether the `<` here starts an element, and is no "less than" or a type's. */
  #startsElement(): boolean {
    ELEMENT.lastIndex = this.#at;
    if (!this.#hasElements || !ELEMENT.test(this.#source)) return false;
    const last = this.#before();
    // `{ <T>(a: T): T; <A>(a: A): A }`, where no element is of use, and `a << b`.
    const isApart = /^[{;]$/.test(last?.text ?? "") || this.#source[this.#at - 1] === "<";
    if (last?.kind === "sign" && isApart) return false;
    const { isValue, isSure } = this.#coming();
    if (isSure || last?.text === ">") return isValue;
    if (ELEMENT.lastIndex > this.#at + 1) return false;
    throw new Unreadable("what may be an element or a sum");
  }

  /** The word before this one, if it is in the same code: what stands before a `{...}` or `${...}` isn't. */
  #before = () => (this.tokens.length > this.#inner().from ? this.tokens.at(-1) : undefined);

  /** What can come after the last word. */
  #coming(): Coming {
    let at = this.tokens.length - 1;
    while (at > this.#inner().from && this.tokens[at]?.text === "!") at -= 1;
    const last = at < this.#inner().from ? undefined : this.tokens[at];
    const { isValue, isSure } = this.#after(last, at);
    // `!a`, or `a!`.
    if (at < this.tokens.length - 1) return { isValue, isSure: isValue };
    return { isValue, isSure };
  }

  #after(last: Token | undefined, at: number): Coming {
    if (!last) return { isValue: true, isSure: true };
    if (last.kind === "sign") return this.#afterSign(last, at);
    if (last.kind === "name" && this.#wantsValue(last, at))
      return { isValue: true, isSure: !ALSO_NAMES.test(last.text) };
    return this.#afterValue(last);
  }

  /** What was said may have ended with the line. */
  #afterValue = (last: Token): Coming => ({ isValue: false, isSure: last.last === this.#line });

  #afterSign(last: Token, at: number): Coming {
    const before = this.tokens[at - 1]?.text;
    switch (last.text) {
      case "}":
        return { isValue: last.line !== this.#line, isSure: false };
      case ")":
        return this.#asks(last) ? { isValue: true, isSure: true } : this.#afterValue(last);
      case "]":
        return this.#afterValue(last);
      case "+":
      case "-":
        return this.#afterSum(last, at);
      case ">":
        return { isValue: true, isSure: before === "=" };
      default:
        return { isValue: true, isSure: true };
    }
  }

  /** `a +`, or `a++`, which `a + +` reads as too. */
  #afterSum({ text }: Token, at: number): Coming {
    let from = at;
    while (this.tokens[from - 1]?.text === text) from -= 1;
    const isOne = (at - from) % 2 === 0;
    return { isValue: isOne, isSure: isOne };
  }

  /** Whether it ends what an `if (...)` or the like asks. */
  #asks({ pair = 0 }: Token): boolean {
    const [word, before] = [this.tokens[pair - 1]?.text ?? "", this.tokens[pair - 2]?.text];
    return /^(?:if|while|for|with)$/.test(word) || (word === "await" && before === "for");
  }

  /** Whether a value follows this name: not one that is something's own, as in `api.delete<User>(1)`. */
  #wantsValue({ text }: Token, at: number): boolean {
    const [dot = "", spread] = [this.tokens[at - 1]?.text, this.tokens[at - 2]?.text];
    return BEFORE_VALUE.test(text) && dot !== "#" && (dot !== "." || spread === ".");
  }

  /** On with a template, past its "`" or the `}` of its last `${`: to its next one, or its end. */
  #template(from: Whole): void {
    this.#at += 1;
    this.#line += lines(this.#take(SAID));
    if (this.#source.startsWith("${", this.#at)) {
      this.#open(from, "${");
      return;
    }
    if (this.#source[this.#at] !== "`") throw new Unreadable("a template that never ends");
    this.#at += 1;
    this.#close(from, "text");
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

  /** The pattern that starts at the `/` here; "" for a division. */
  #pattern(): string {
    const { isValue, isSure } = this.#coming();
    if (!isValue && isSure) return "";
    const at = this.#at;
    const text = this.#takeWhole(PATTERN);
    if (this.#unended.times === MOST_UNENDED || (!isSure && text)) this.#isInDoubt = true;
    if (!isValue) this.#at = at;
    return isValue ? text : "";
  }
}

/**
 * Throws (`Unreadable`) for a file with a template or an element that never ends, to this reader at least, and
 * for one it may read wrong.
 * `hasElements` is for one whose `<p>` is part of a page (`.tsx`), not a type.
 */
export const tokensOf = (source: string, hasElements = false): Token[] =>
  new Reading(source, hasElements).tokens;
