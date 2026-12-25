// What a test file asks of its tests, call by call, whatever they are called there, for test-syntax.ts: the
// steps of `it.skip.each(rows)(...)`, and what is sure of the names and texts among them.
import { type Token, tokensOf, Unreadable } from "./code-words.ts";
import { hidesTests } from "./hidden-tests.ts";
import { Names } from "./test-names.ts";

export const TESTS = ["it", "test", "describe", "suite", "context", "specify"];
export const HOOKS = ["beforeEach", "beforeAll"];
/** Where the names above come from, by those who import all of it as one. */
const RUNNERS = /^(?:node:test|bun:test|mocha|vitest|@jest\/globals|@playwright\/test)$/;

/** A test file's text; `page` where a `<p>` in it is part of a page, as in `.tsx`. */
export type Source = string | { page: string };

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
/** Whether something always holds, or never does; null when that depends, "unsure" when this can't tell. */
export type Held = boolean | null | "unsure";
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
  /** `import * as v from "vitest"`. */
  readonly #all = new Set<string>();
  readonly names: Names;

  constructor(source: Source, roots: string[], unlessKnown: string[]) {
    const [text, isPage] = typeof source === "string" ? [source, false] : [source.page, true];
    this.tokens = tokensOf(text, isPage);
    if (hidesTests(text, this.tokens, isPage))
      throw new Unreadable("a test that may be off where this can't see it");
    this.names = new Names(this.tokens);
    const own = unlessKnown.filter((name) => !this.names.isKnown(name));
    for (const root of [...roots, ...own]) this.#tests.set(root, { root, links: [] });
    for (const at of this.tokens.keys()) this.#name(at);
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
    const value = /^(?:const|let|var)$/.test(word) ? this.#valueFrom(at + 1) : -1;
    if (value >= 0) this.#means(at + 1, { from: value, to: this.#endOf(value) });
  }

  #means(at: number, value: Span): void {
    const name = this.text(at);
    const { from, to } = this.#chosen(value) ?? value;
    const chain = this.isTest(from) ? this.chainAt(from) : undefined;
    if (chain && name === "{") this.#taken(at, chain);
    else if (chain && chain.to === to && this.names.isOne(name)) this.#tests.set(name, chain);
    else if (this.#isRunner(value)) this.#all.add(name);
    else if (to - from === 1 || this.#isObject(value)) this.names.gets(at, from);
  }

  /** `{ skip: true }`, also `as const`. */
  #isObject({ from, to }: Span): boolean {
    const end = this.past(from) + 1;
    const isWhole = end === to || /^(?:as|satisfies)$/.test(this.text(end));
    return this.text(from) === "{" && isWhole;
  }

  /** `require("vitest")`, `await import("vitest")`. */
  #isRunner({ from, to }: Span): boolean {
    const at = this.text(from) === "await" ? from + 1 : from;
    const isBrought = /^(?:require|import)$/.test(this.text(at)) && this.text(at + 1) === "(";
    return isBrought && to === at + 4 && this.#isRunnersName(at + 2);
  }

  #isRunnersName(at: number): boolean {
    const one = this.tokens[at];
    return one?.kind === "text" && RUNNERS.test(one.text.slice(1, -1));
  }

  /** Where what starts at `at` ends. */
  #endOf(at: number): number {
    let i = this.past(at) + 1;
    while (i < this.tokens.length && !this.ends(i) && this.text(i) !== ",") i = this.past(i) + 1;
    return i;
  }

  /** What `a ? b : c` comes to, where `a` always holds or never does; null for anything else. */
  #chosen({ from, to }: Span): Span | null {
    const signs: number[] = [];
    for (let i = from; i < to; i = this.past(i) + 1) if (this.#isChoice(i)) signs.push(i);
    const [ask = from, other = to, ...more] = signs;
    if (more.length || this.text(ask) !== "?" || this.text(other) !== ":") return null;
    const when = this.holds({ from, to: ask });
    if (typeof when !== "boolean") return null;
    return when ? { from: ask + 1, to: other } : { from: other + 1, to };
  }

  /** Whether it is the `?` or the `:` of `a ? b : c`, and not one of `a?.b`, `a ?? b` or `a?: b`. */
  #isChoice(at: number): boolean {
    if (this.text(at) === ":") return true;
    return this.text(at) === "?" && !/^[.?:]$/.test(this.text(at + 1)) && this.text(at - 1) !== "?";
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

  /** `import * as v from "vitest"`, `import later from "node:test"`, `import { it as later }`. */
  #imported(at: number): void {
    const isAll = this.text(at) === "*";
    const name = isAll ? at + 2 : at;
    const isRunners = this.tokens[name]?.kind === "name" && this.#isRunnersName(name + 2);
    if (isRunners && isAll) this.#all.add(this.text(name));
    else if (isRunners) this.#tests.set(this.text(name), { root: "test", links: [] });
    else this.#importedBy(at);
  }

  #importedBy(open: number): void {
    for (const { from, to } of this.parts(open)) {
      const its = this.#tests.get(this.text(from));
      if (its && this.text(from + 1) === "as") this.#tests.set(this.text(to - 1), its);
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
    const isNew = /^(?:\.|function|as|const|let|var)$/.test(this.text(at - 1));
    return !isNew && this.#tests.has(this.text(this.#rootAt(at)));
  }

  /** Where the name of the test asked at `at` is: past the `v.` of `v.it`. */
  #rootAt(at: number): number {
    return this.#all.has(this.text(at)) && this.text(at + 1) === "." ? at + 2 : at;
  }

  /** What the name at `at` is asked for, step by step. */
  chainAt(at: number): Chain {
    const root = this.#rootAt(at);
    const its = this.#tests.get(this.text(root)) ?? { root: "", links: [] };
    const chain = { root: its.root, links: [...its.links], from: at, to: root + 1 };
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

  /**
   * `(it.skip)(...)`, `(it as Any).skip(...)` and `(true ? it.skip : it)(...)`: out of brackets that come
   * to nothing else.
   */
  #outOf(chain: Chain): number {
    const { from, to } = chain;
    const open = this.tokens[from]?.within ?? -1;
    const before = this.tokens[open - 1];
    const isCall = before?.kind === "name" || /^[)\]>]$/.test(before?.text ?? "");
    if (this.text(open) !== "(" || isCall) return to;
    const all = { from: open + 1, to: this.past(open) };
    const its = this.#chosen(all) ?? all;
    const isWhole = to === its.to || /^(?:as|satisfies)$/.test(this.text(to));
    if (from !== its.from || !isWhole) return to;
    chain.from = open;
    return all.to + 1;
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
    const one = this.tokens[from];
    const its = one?.kind === "name" ? this.#standsFor(one.text) : one;
    if (to - from !== 1 || its?.kind !== "text") return null;
    return its.text.slice(1, -1).replace(/\\(.)/g, "$1");
  }

  #standsFor(name: string): Token | undefined {
    return this.names.isOne(name) ? this.names.values(name)[0] : undefined;
  }

  /** Whether it always holds, or never does. */
  holds(span: Span): Held {
    let { from, to } = span;
    while (this.text(from) === "(" && this.past(from) === to - 1) [from, to] = [from + 1, to - 1];
    const [either, both] = [this.#joinedBy("|", { from, to }), this.#joinedBy("&", { from, to })];
    // `a || b` holds once one does; `a && b` doesn't once one doesn't.
    if (either.length > 1) return this.#allTold(either, true);
    if (both.length > 1) return this.#allTold(both, false);
    let at = from;
    while (this.text(at) === "!") at += 1;
    if (at === from) return to - from === 1 ? this.#holdsAlone(from) : null;
    const not = this.holds({ from: at, to });
    return typeof not === "boolean" ? not !== ((at - from) % 2 === 1) : not;
  }

  /** What several come to, where one that is `settles` says it for all. */
  #allTold(parts: Span[], settles: boolean): Held {
    const all = parts.map((one) => this.holds(one));
    if (all.includes(settles)) return settles;
    if (all.includes("unsure")) return "unsure";
    return all.includes(null) ? null : !settles;
  }

  #holdsAlone(at: number): Held {
    const one = this.tokens[at];
    if (!one) return null;
    if (one.kind !== "name" || !this.names.isKnown(one.text)) return truth(one);
    const its = this.#standsFor(one.text);
    if (its) return truth(its);
    return this.names.values(one.text).some((value) => truth(value) !== null) ? "unsure" : null;
  }

  /** The parts of `a || b`, by one of its signs; one part when there is none. */
  #joinedBy(sign: string, { from, to }: Span): Span[] {
    const parts: Span[] = [];
    let start = from;
    for (let i = from; i < to; i = this.past(i) + 1) {
      if (this.text(i) !== sign || this.text(i + 1) !== sign) continue;
      parts.push({ from: start, to: i });
      start = i + 2;
      i += 1;
    }
    return [...parts, { from: start, to }];
  }
}
