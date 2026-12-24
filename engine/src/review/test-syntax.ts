// Which tests of a file never run, read from its own words (code-words.ts), for the hunt for dodges
// (dodges.ts). It says only what is sure to be so whatever holds when they run: a test skipped by `if`,
// `? :` or `skipIf` where something holds can be fair, and is the fresh agent's to try.
import { type Chain, HOOKS, type Link, type Span, TESTS, TestCalls } from "./test-calls.ts";

/** A test that never runs whole, or that keeps all others from running. */
export interface Off {
  title: string;
  line: number;
  /** It is skipped; it is set to run alone; or it ends before its last line. */
  how: "skip" | "only" | "cut";
}

const OFF_BY_NAME = new Map<string, Off["how"]>([
  ...TESTS.map((name) => [`x${name}`, "skip"] as const),
  ...["fit", "fdescribe"].map((name) => [name, "only"] as const),
]);
const SKIPS = ["skip", "todo", "fixme"];
/** What gives a test to be named, and names none itself. */
const MAKES = ["each", "for", "skipIf", "runIf", "extend"];
const HOW_IT_RUNS = "concurrent sequential shuffle fails describe parallel serial step".split(" ");
const KNOWN = new Set([...SKIPS, "only", ...MAKES, ...HOW_IT_RUNS, ...HOOKS]);

const ALL = "every test of the file";

/** A test, a group or a hook as it is defined. */
interface Defined {
  args: Span[];
  title: string;
  isHook: boolean;
}

interface Body extends Span {
  given: Set<string>;
}

const CONDITION = /^(?:[?:&|]|else|catch|case|if|while|switch)$/;
const CONTROL = /^(?:if|for|while|switch|catch)$/;

const nameOf = (link: Link | undefined) => (link && "name" in link ? link.name : undefined);
const namesOf = ({ root, links }: Chain) => [root, ...links.flatMap((one) => nameOf(one) ?? [])];

class TestFile extends TestCalls {
  readonly #defined: (Defined & Span)[] = [];
  readonly off: Off[] = [];

  constructor(source: string) {
    super(source, [...TESTS, ...OFF_BY_NAME.keys(), ...HOOKS]);
    for (const at of this.tokens.keys()) if (this.isTest(at)) this.#look(this.chainAt(at));
  }

  /**
   * Whether what starts at `at` is reached whatever holds, up to the bracket `until`, or to the file's
   * end. A function on the way is one that a test, or the file, runs; before `until` it may never be.
   */
  #isSure(at: number, until = -1): boolean {
    for (let i: number | null = at; i !== null; ) {
      const start: number | null = this.#unconditional(i, until < 0);
      if (start === null) return false;
      const open = this.tokens[start]?.within ?? -1;
      if (open === until || open < 0) return true;
      i = until >= 0 && [start, open].some((one) => this.#isFunctions(one)) ? null : open;
    }
    return false;
  }

  /** Whether the brace, or the expression, at `at` is what a function does. */
  #isFunctions(at: number): boolean {
    const before = this.text(at - 1);
    if (before === ">") return this.text(at - 2) === "=";
    return this.text(at) === "{" && before === ")";
  }

  /** Where what holds `at` starts, when no condition is on it, nor a loop unless `inLoops`; else null. */
  #unconditional(at: number, inLoops: boolean): number | null {
    for (let i = at; ; ) {
      const before = this.text(i - 1);
      if (CONDITION.test(before)) return null;
      const next = before === ")" ? this.#pastControl(i - 1, inLoops) : this.#outward(i);
      if (next === null || next === i) return next;
      i = next;
    }
  }

  /** Where `if (...)` starts, by its last bracket, when it always holds; what follows that for no control. */
  #pastControl(close: number, inLoops: boolean): number | null {
    const open = this.tokens[close]?.pair ?? 0;
    const control = this.text(open - 1);
    if (!CONTROL.test(control)) return close + 1;
    const always = this.holds({ from: open + 1, to: close });
    return always || (control === "for" && inLoops) ? open - 1 : null;
  }

  /** Where the word before `at`, or what is called there, starts; `at` when it stands alone. */
  #outward(at: number): number {
    if (/^(?:await|void|return|try)$/.test(this.text(at - 1))) return at - 1;
    const isCall = /^[([]$/.test(this.text(at)) && this.tokens[at - 1]?.kind === "name";
    return isCall ? this.#first(at) : at;
  }

  /** Where what is called by the bracket at `at` starts. */
  #first(at: number): number {
    let i = at - 1;
    while (this.text(i - 1) === ".") i = this.tokens[i - 2]?.pair ?? i - 2;
    return i;
  }

  // Which are off.

  #look(chain: Chain): void {
    const { how, call } = this.#asked(chain);
    if (!call || !this.#isSure(chain.from)) return;
    const args = this.parts(call.from);
    const isDefined = this.#defines(chain, args);
    const one = { ...call, args, ...this.#titled(chain, args) };
    if (isDefined) this.#defined.push(one);
    const off = isDefined
      ? (how ?? this.#byOptions(args) ?? this.#byBody(one))
      : this.#skipsAround(how, args);
    if (!off) return;
    const title = isDefined ? one.title : this.#around(chain.from);
    this.off.push({ title, line: this.tokens[chain.from]?.line ?? 1, how: off });
  }

  /** Playwright's `test.skip()`, for the test or the file it is in, whatever holds. */
  #skipsAround(how: Off["how"] | undefined, [when]: Span[]): Off["how"] | undefined {
    return how === "skip" && (!when || this.holds(when)) ? how : undefined;
  }

  #around(at: number): string {
    return this.#defined.findLast(({ from, to }) => from < at && at < to)?.title ?? ALL;
  }

  #titled(chain: Chain, [first]: Span[]): Pick<Defined, "title" | "isHook"> {
    if (namesOf(chain).some((name) => HOOKS.includes(name))) return { title: ALL, isHook: true };
    return { title: (first && this.said(first)) ?? this.#words(first), isHook: false };
  }

  #words(span: Span | undefined): string {
    const all = span ? this.tokens.slice(span.from, span.to).map(({ text }) => text) : [];
    return all.join("").slice(0, 60);
  }

  /** What its names say of whether it runs, and the call that defines it, if one does. */
  #asked({ root, links }: Chain): { how: Off["how"] | undefined; call?: Span } {
    const at = links.findIndex(
      (one, n) => "call" in one && !MAKES.includes(nameOf(links[n - 1]) ?? ""),
    );
    const [until, last] = [links.slice(0, at), links[at]];
    const names = until.flatMap((one) => nameOf(one) ?? []);
    if (!last || !("call" in last) || !names.every((name) => KNOWN.has(name)))
      return { how: undefined };
    const isOff = until.some(
      (one, n) => "call" in one && this.#isOffWhen(nameOf(until[n - 1]) ?? "", one.call),
    );
    const isSkipped = isOff || names.some((name) => SKIPS.includes(name));
    const alone = names.includes("only") ? "only" : undefined;
    return { how: isSkipped ? "skip" : (OFF_BY_NAME.get(root) ?? alone), call: last.call };
  }

  /** `skipIf(true)`, `runIf(false)`. */
  #isOffWhen(name: string, call: Span): boolean {
    const [when] = this.parts(call.from);
    const wants = new Map([
      ["skipIf", true],
      ["runIf", false],
    ]).get(name);
    return wants !== undefined && when !== undefined && this.holds(when) === wants;
  }

  /** Whether that call names a test, and doesn't say when the one around it is to be skipped. */
  #defines(chain: Chain, args: Span[]): boolean {
    const names = namesOf(chain);
    if (HOOKS.some((name) => names.includes(name))) return true;
    const [first, second] = args;
    const isNamed = first !== undefined && this.said(first) !== null;
    if (!first || !second) return isNamed && names.includes("todo");
    if (this.said(second) !== null || this.#bodyOf(first)) return false;
    // Playwright's `test.skip(onWindows, why)` reads as one of these; its groups' doesn't.
    const isPlaywrights = chain.root === "test" && !names.includes("describe");
    return isNamed || !isPlaywrights || args.some((one) => this.#bodyOf(one));
  }

  /** `{ skip: true }` among what it is given. */
  #byOptions(args: Span[]): Off["how"] | undefined {
    const options = args.flatMap(({ from }) => (this.text(from) === "{" ? this.parts(from) : []));
    const on = options.flatMap(({ from, to }) => {
      const isWhole = to - from > 2;
      const holds = this.holds({ from: isWhole ? from + 2 : from, to });
      return holds ? [(this.tokens[from]?.text ?? "").replace(/^["']|["']$/g, "")] : [];
    });
    if (on.some((name) => SKIPS.includes(name))) return "skip";
    return on.includes("only") ? "only" : undefined;
  }

  /** A function's names for what it is given, and what it does; undefined for anything else. */
  #bodyOf({ from, to }: Span): Body | undefined {
    const isFunction = /^(?:async|function)$/.test(this.text(from));
    for (let i = from; i < to; i = this.past(i) + 1) {
      const isArrow = this.text(i) === "=" && this.text(i + 1) === ">";
      const isBrace = isFunction && this.text(i) === "{" && this.past(i) === to - 1;
      if (!isArrow && !isBrace) continue;
      const given = new Set(this.tokens.slice(from, i).map(({ text }) => text));
      return { given, from: isArrow ? i + 2 : i, to };
    }
    return undefined;
  }

  /** Whether it stops itself, whatever holds: by a `skip()` of its own, or a `return` before its end. */
  #byBody({ args, isHook }: Defined): Off["how"] | undefined {
    const [body] = args.flatMap((one) => this.#bodyOf(one) ?? []);
    if (!body) return undefined;
    const isBlock = this.text(body.from) === "{";
    const steps = this.tokens.slice(body.from, isBlock ? body.to : body.from + 1);
    for (const n of steps.keys()) {
      const how = this.#stopsAt(body.from + n, body, isHook);
      if (how && (!isBlock || this.#isSure(body.from + n, body.from))) return how;
    }
    return undefined;
  }

  #stopsAt(at: number, { from, given }: Body, isHook: boolean): Off["how"] | undefined {
    if (this.#skipsItself(at, given)) return "skip";
    return !isHook && this.#returnsEarly(at, from) ? "cut" : undefined;
  }

  /** `ctx.skip()`, or `skip()` for a test given it by name. */
  #skipsItself(at: number, given: Set<string>): boolean {
    if (!given.has(this.text(at)) || this.text(at - 1) === ".") return false;
    const words = [0, 1, 2, 3].map((n) => this.text(at + n)).join("");
    const open = words.startsWith("skip(") ? at + 1 : words.endsWith(".skip(") ? at + 3 : -1;
    if (open < 0) return false;
    const [when] = this.parts(open);
    return !when || this.holds(when) === true;
  }

  /** A `return` of nothing with more of the test after it, or with nothing before it. */
  #returnsEarly(at: number, block: number): boolean {
    const one = this.tokens[at];
    if (one?.kind !== "name" || one.text !== "return") return false;
    // What a `try` ends with, before its `finally`.
    if (this.text(one.within - 1) === "try") return false;
    const isNamed = /^(?:undefined|null)$/.test(this.text(at + 1)) && this.ends(at + 2);
    const isBare = this.ends(at + 1) || (this.tokens[at + 1]?.line ?? 0) > one.line;
    if (!isNamed && !isBare) return false;
    const rest = this.tokens.slice(at + (isBare ? 1 : 2), this.past(block));
    return at === block + 1 || rest.some(({ text }) => !/^[;}]$/.test(text));
  }
}

/** The tests of a file that never run whole, or that keep others from running. */
export const testsOff = (source: string): Off[] => new TestFile(source).off;
