// What the names of a file stand for, for test-calls.ts: only where one is given one plain value, once. Told
// apart by no more than the file's order of words, so a name defined twice, or changed, is never sure.
import type { Token } from "./code-words.ts";

/** What a name has been found to be. */
interface Named {
  /** How often it is defined: also as what a function is given, or imported. */
  times: number;
  isChanged: boolean;
  /** Where each plain value, or object, it is defined by starts. */
  values: number[];
}

const DECLARES = /^(?:const|let|var)$/;
/** What follows a name that is given another value. */
const CHANGES = /^(?:=(?![=>])|(?:[-+*/%&|^]|\*\*|&&|\|\||\?\?|<<|>>>?)=(?!=)|\+\+|--)/;
/** What has a `(...)` before its `{` and is no function. */
export const CONTROL = /^(?:if|for|while|switch|with)$/;

export class Names {
  readonly #tokens: Token[];
  readonly #named = new Map<string, Named>();

  constructor(tokens: Token[]) {
    this.#tokens = tokens;
    // Up to where every name is defined, or changed: what a function is given, `const { a, b }`, `[a] = b`.
    let [given, set] = [0, 0];
    for (const [at, { kind }] of tokens.entries()) {
      if (this.#isGiven(at)) given = Math.max(given, this.#past(at));
      if (this.#isSetTo(at)) set = Math.max(set, this.#past(at));
      if (kind === "name") this.#note(at, at < given, at < set);
    }
  }

  #note(at: number, isGiven: boolean, isSet: boolean): void {
    if (isGiven || this.#isDefined(at)) this.#of(at).times += 1;
    else if (isSet || this.#isChanged(at)) this.#of(at).isChanged = true;
  }

  #text(at: number): string {
    const one = this.#tokens[at];
    return one && one.kind !== "text" ? one.text : "";
  }

  #past(at: number): number {
    return Math.max(at, this.#tokens[at]?.pair ?? at);
  }

  #of(at: number): Named {
    const name = this.#text(at);
    const one = this.#named.get(name) ?? { times: 0, isChanged: false, values: [] };
    this.#named.set(name, one);
    return one;
  }

  /** Whether the bracket at `at` holds names being defined. */
  #isGiven(at: number): boolean {
    const [text, before, end] = [this.#text(at), this.#text(at - 1), this.#past(at)];
    if (/^[{[]$/.test(text) && DECLARES.test(before)) return true;
    if (text === "{" && /^(?:import|type|,)$/.test(before)) return this.#text(end + 1) === "from";
    if (text !== "(" || end === at || CONTROL.test(before)) return false;
    const next = this.#text(end + 1);
    const isCall = this.#tokens[at - 1]?.kind === "name" && before !== "async";
    return (
      next === "{" || (next === "=" && this.#text(end + 2) === ">") || (next === ":" && !isCall)
    );
  }

  /** Whether the bracket at `at` holds names being given another value: `[a, b] = c`. */
  #isSetTo(at: number): boolean {
    const end = this.#past(at);
    if (!/^[{[]$/.test(this.#text(at)) || end === at) return false;
    const before = this.#tokens[at - 1];
    const isPlace = before?.kind === "name" || /^[)\]]$/.test(before?.text ?? "");
    return !isPlace && this.#text(end + 1) === "=" && !/^[=>]$/.test(this.#text(end + 2));
  }

  #isDefined(at: number): boolean {
    const [before, next] = [this.#text(at - 1), this.#text(at + 1)];
    if (/^(?:const|let|var|function|class|import)$/.test(before)) return true;
    if (before === "*" && this.#text(at - 2) === "function") return true;
    if (before === "as" && this.#text(at - 2) === "*") return true;
    return next === "=" && this.#text(at + 2) === ">";
  }

  #isChanged(at: number): boolean {
    const [before, last] = [this.#text(at - 1), this.#text(at - 2)];
    if (before === ".") return false;
    const signs = [1, 2, 3, 4].map((n) => this.#tokens[at + n]);
    const end = signs.findIndex((one) => one?.kind !== "sign");
    const next = signs.slice(0, end < 0 ? 4 : end).map((one) => one?.text);
    if (CHANGES.test(next.join(""))) return true;
    const isLoops = before === "(" && last === "for" && /^(?:of|in)$/.test(this.#text(at + 1));
    return isLoops || (/^[-+]$/.test(before) && last === before);
  }

  /** Notes that the name at `at` is defined by the plain value, or the object, at `value`. */
  gets(at: number, value: number): void {
    this.#of(at).values.push(value);
  }

  isKnown(name: string): boolean {
    return this.#named.has(name);
  }

  /** Whether a name stands for one thing all through the file. */
  isOne(name: string): boolean {
    const one = this.#named.get(name);
    return one?.times === 1 && !one.isChanged;
  }

  /** Where each value a name may stand for starts; the only one it can, where `isOne`. */
  starts(name: string): number[] {
    return this.#named.get(name)?.values ?? [];
  }

  values(name: string): Token[] {
    return this.starts(name).flatMap((at) => this.#tokens[at] ?? []);
  }
}
