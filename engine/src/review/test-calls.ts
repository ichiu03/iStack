// What a test file asks of its tests, call by call, whatever they are called there, for test-syntax.ts: the
// steps of `it.skip.each(rows)(...)`, and what is sure of the names and texts among them.
import { type Token, tokensOf } from "./code-words.ts";

export const TESTS = ["it", "test", "describe", "suite", "context", "specify"];
export const HOOKS = ["beforeEach", "beforeAll"];

/** From the first token to the one after the last. */
export interface Span {
  from: number;
  to: number;
}
/** A step of `it.skip.each(rows)(...)`: a name, or a call by its brackets. */
export type Link = { name: string } | { call: Span };
export interface Chain {
  root: string;
  links: Link[];
  from: number;
  to: number;
}
/** Whether one word always holds, or never does; null when that isn't sure. */
function truth({ kind, text }: Token): boolean | null {
  if (kind === "text") return text.includes("${") ? null : text.length > 2;
  if (kind === "number") return Number(text) !== 0;
  if (/^(?:false|undefined|null)$/.test(text)) return false;
  return text === "true" ? true : null;
}

/** A file's words, what its names stand for, and what is asked of a test, step by step. */
export class TestCalls {
  readonly tokens: Token[];
  readonly #tests = new Map<string, Pick<Chain, "root" | "links">>();
  /** What a name stands for all through the file; null once it could be two things. */
  readonly #values = new Map<string, Token | null>();

  constructor(source: string, roots: string[]) {
    this.tokens = tokensOf(source);
    for (const root of roots) this.#tests.set(root, { root, links: [] });
    this.tokens.forEach((_, at) => {
      this.#name(at);
    });
  }

  text(at: number): string {
    const one = this.tokens[at];
    return one && one.kind !== "text" ? one.text : "";
  }

  /** Whether what came before `at` ends there. */
  ends(at: number): boolean {
    const [last, next] = [this.tokens[at - 1], this.tokens[at]];
    if (!next || /^[;,)}]$/.test(this.text(at))) return true;
    return next.line > (last?.last ?? 0) && !/^[?.&|=+*/%<>([-]$/.test(this.text(at));
  }

  // What a name stands for.

  #name(at: number): void {
    const word = this.text(at);
    if (word === "import") this.#imported(at + 1);
    const isSet = word === "const" || (/^(?:let|var)$/.test(word) && !this.#isSetAgain(at + 1));
    const value = isSet ? this.#valueFrom(at + 1) : -1;
    if (value >= 0) this.#means(at + 1, value);
  }

  #means(at: number, value: number): void {
    const [name, one] = [this.text(at), this.tokens[value]];
    const chain = this.isTest(value) ? this.chainAt(value) : undefined;
    if (chain && name === "{") this.#taken(at, chain);
    else if (chain && this.ends(chain.to)) this.#tests.set(name, chain);
    else if (one && this.ends(value + 1)) this.#stands(name, one);
  }

  #stands(name: string, value: Token): void {
    const was = this.#values.get(name);
    this.#values.set(name, was === undefined || was?.text === value.text ? value : null);
  }

  /** Where the value of the name at `at` starts, past any type; -1 for none. */
  #valueFrom(at: number): number {
    let i = this.tokens[at]?.pair ?? at;
    for (i += 1; i < this.tokens.length && !this.ends(i); i += 1) {
      if (this.text(i) === "=" && this.text(i + 1) !== ">") return i + 1;
      i = this.past(i);
    }
    return -1;
  }

  /** Whether the name at `but` is given another value anywhere. */
  #isSetAgain(but: number): boolean {
    const isSet = (at: number) =>
      this.text(at + 1) === "=" && this.text(at + 2) !== "=" && this.text(at - 1) !== ".";
    const name = this.text(but);
    return this.tokens.some((_, at) => at !== but && this.text(at) === name && isSet(at));
  }

  /** `import { it as later }`. */
  #imported(at: number): void {
    for (let i = at; i < (this.tokens[at]?.pair ?? 0); i += 1) {
      const from = this.#tests.get(this.text(i));
      if (from && this.text(i + 1) === "as") this.#tests.set(this.text(i + 2), from);
    }
  }

  /** `const { skip: later } = it`. */
  #taken(at: number, { root, links }: Chain): void {
    for (const { from, to } of this.parts(at)) {
      const name = this.text(from);
      this.#tests.set(this.text(to - 1), { root, links: [...links, { name }] });
    }
  }

  // The calls of a test.

  isTest(at: number): boolean {
    return this.#tests.has(this.text(at)) && !/^(?:\.|function|as|const)$/.test(this.text(at - 1));
  }

  /** What the name at `at` is asked for, step by step. */
  chainAt(at: number): Chain {
    const { root, links } = this.#tests.get(this.text(at)) ?? { root: "", links: [] };
    const chain = { root, links: [...links], from: at, to: at + 1 };
    for (let next = this.#step(chain); next > chain.to; next = this.#step(chain)) chain.to = next;
    return chain;
  }

  /** Takes in the next step, and answers where it ends; where it started when there is none. */
  #step(chain: Chain): number {
    const { to } = chain;
    const [one, next] = [this.tokens[to], this.text(to + 1)];
    if (one?.kind === "text") return one.text.startsWith("`") ? this.#called(chain, to) : to;
    switch (one?.text) {
      case "(":
        return this.#called(chain, to);
      case ".":
        return this.#named(chain, to + 1);
      case "[":
        return this.#between(chain, to);
      case "<":
        return this.#pastTypes(to);
      case "!":
        return /^[.([]$/.test(next) ? to + 1 : to;
      case "?":
        return next === "." ? this.#perhaps(chain, to + 2) : to;
      default:
        return this.#outOf(chain);
    }
  }

  #called(chain: Chain, at: number): number {
    const end = this.past(at);
    chain.links.push({ call: { from: at, to: end } });
    return end + 1;
  }

  /** `it?.skip`, `it?.["skip"]`. */
  #perhaps(chain: Chain, at: number): number {
    return /^[([]$/.test(this.text(at)) ? at : this.#named(chain, at);
  }

  #named(chain: Chain, at: number): number {
    chain.links.push({ name: this.text(at) });
    return at + 1;
  }

  /** `it["skip"]`. */
  #between(chain: Chain, at: number): number {
    const name = this.said({ from: at + 1, to: this.tokens[at]?.pair ?? at });
    if (name === null) return at;
    chain.links.push({ name });
    return (this.tokens[at]?.pair ?? at) + 1;
  }

  /** `it.each<Row>(rows)`. */
  #pastTypes(at: number): number {
    let [i, deep] = [at + 1, 1];
    while (deep > 0 && i < this.tokens.length && this.text(i) !== ";") {
      if (this.text(i) === "<") deep += 1;
      if (this.#isTypesEnd(i)) deep -= 1;
      i = this.past(i) + 1;
    }
    return this.text(i) === "(" ? i : at;
  }

  #isTypesEnd(at: number): boolean {
    return this.text(at) === ">" && this.text(at - 1) !== "=";
  }

  /** `(it.skip)(...)` and `(it as Any).skip(...)`: out of brackets that hold nothing else. */
  #outOf(chain: Chain): number {
    const { from, to } = chain;
    const [open, before] = [from - 1, this.tokens[from - 2]];
    const close = this.past(open);
    const isCall = before?.kind === "name" || /^[)\]>]$/.test(before?.text ?? "");
    const isWhole = to === close || /^(?:as|satisfies)$/.test(this.text(to));
    if (this.text(open) !== "(" || isCall || !isWhole) return to;
    chain.from = open;
    return close + 1;
  }

  /** The other half of a bracket that opens at `at`; else `at`. */
  past(at: number): number {
    return Math.max(at, this.tokens[at]?.pair ?? at);
  }

  /** What a call, a list or an object holds, between its commas. */
  parts(open: number): Span[] {
    const close = this.tokens[open]?.pair ?? open;
    const parts: Span[] = [];
    let from = open + 1;
    for (let i = open + 1; i <= close; i = this.past(i) + 1) {
      if (i !== close && this.text(i) !== ",") continue;
      if (i > from) parts.push({ from, to: i });
      from = i + 1;
    }
    return parts;
  }

  // What is sure.

  /** What a text, or a name that stands for one, says; null for anything else. */
  said({ from, to }: Span): string | null {
    const one = this.#standing(from);
    if (to - from !== 1 || one?.kind !== "text") return null;
    return one.text.slice(1, -1).replace(/\\(.)/g, "$1");
  }

  #standing(at: number): Token | undefined {
    const one = this.tokens[at];
    return (one?.kind === "name" && this.#values.get(one.text)) || one;
  }

  /** Whether it always holds, or never does; null when that isn't sure. */
  holds({ from, to }: Span): boolean | null {
    if (this.text(from) === "!") {
      const not = this.holds({ from: from + 1, to });
      return not === null ? null : !not;
    }
    if (this.text(from) === "(" && this.past(from) === to - 1)
      return this.holds({ from: from + 1, to: to - 1 });
    const one = to - from === 1 ? this.#standing(from) : undefined;
    return one ? truth(one) : null;
  }
}
