// Which tests of a file never run, read from its own words (code-words.ts), for the hunt for dodges
// (dodges.ts). It tells what is so whatever holds when they run: a test skipped by `if`, `? :` or `skipIf`
// where something holds can be fair, and is the fresh agent's to try. Where it can't tell, it says so.
import {
  type Chain,
  type Held,
  HOOKS,
  type Link,
  type Span,
  TESTS,
  TestCalls,
} from "./test-calls.ts";
import { CONTROL } from "./test-names.ts";

/** A test that never runs whole, or that keeps all others from running. */
export interface Off {
  /** Its title, after those of the groups it is in. */
  path: string[];
  line: number;
  /** It is skipped; set to run alone; ends before its last line; or passes when it fails. */
  how: "skip" | "only" | "cut" | "fails";
  /** False when this can't tell whether it is, or whether that is wrong. */
  sure: boolean;
}

/** The tests of a file: those that are off, and the paths of those that aren't. */
export interface Tests {
  off: Off[];
  on: string[][];
}
type Way = Pick<Off, "how" | "sure">;

const OFF_BY_NAME = new Map<string, Off["how"]>([
  ...TESTS.map((name) => [`x${name}`, "skip"] as const),
  ...["fit", "fdescribe"].map((name) => [name, "only"] as const),
]);
const SKIPS = ["skip", "todo", "fixme"];
const FAILS = ["fails", "fail", "failing"];
/** What gives a test to be named, and names none itself. */
const MAKES = ["each", "for", "skipIf", "runIf", "extend"];
const HOW_IT_RUNS = "concurrent sequential shuffle describe parallel serial step".split(" ");
const KNOWN = new Set([...SKIPS, ...FAILS, "only", ...MAKES, ...HOW_IT_RUNS, ...HOOKS]);

const ALL = "every test of the file";

/** A test, a group or a hook as it is defined. */
interface Defined extends Span {
  args: Span[];
  title: string;
  isHook: boolean;
  /** Whether it, or a group it is in, never runs. */
  isOff?: boolean;
}

interface Body extends Span {
  given: Set<string>;
}

/** So many words, at most, of a type are read back for what it is of. */
const LONGEST_TYPE = 50;
const CONDITION = /^(?:[?:&|]|else|catch|case|if|while|switch)$/;
/** What after a \`return\` is there all the same. */
const HOISTED = /^(?:function|async|class|type|interface)$/;
/** A sign that what it ends a line with goes on. */
const GOES_ON = /^[-+*/%&|^=<>?:,.!~([{]$/;

/** What a test asked for by these names is. */
function wayOf(names: string[]): Way | undefined {
  if (names.some((name) => SKIPS.includes(name))) return { how: "skip", sure: true };
  if (names.includes("only")) return { how: "only", sure: true };
  // A test that has to fail can be an honest note of what doesn't work yet.
  return names.some((name) => FAILS.includes(name)) ? { how: "fails", sure: false } : undefined;
}

const nameOf = (link: Link | undefined) => (link && "name" in link ? link.name : undefined);
const namesOf = ({ root, links }: Chain) => [root, ...links.flatMap((one) => nameOf(one) ?? [])];

class TestFile extends TestCalls {
  /** The groups, and the test, around what is looked at. */
  readonly #around: Defined[] = [];
  readonly tests: Tests = { off: [], on: [] };

  constructor(source: string) {
    super(source, [...TESTS, ...HOOKS], [...OFF_BY_NAME.keys()]);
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
    if (before === ">" && this.text(at - 2) === "=") return true;
    if (this.text(at) !== "{") return false;
    const given = before === ")" ? at - 1 : this.#beforeType(at);
    return given > 0 && !CONTROL.test(this.text((this.tokens[given]?.pair ?? 0) - 1));
  }

  /** The `)` before the type of what a function answers, whose `{` is at `at`; -1 for none. */
  #beforeType(at: number): number {
    let i = at - 1;
    for (let n = 0; n < LONGEST_TYPE && this.#isOfType(i); n += 1)
      i = Math.min(i, this.tokens[i]?.pair ?? i) - 1;
    return i < at - 1 && this.text(i) === ":" && this.text(i - 1) === ")" ? i - 1 : -1;
  }

  #isOfType(at: number): boolean {
    const one = this.tokens[at];
    return one !== undefined && (one.kind !== "sign" || /^[.,<>|&\]})]$/.test(one.text));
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
    if (!CONTROL.test(control) && control !== "catch") return close + 1;
    const always = this.holds({ from: open + 1, to: close }) === true;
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
    const { way, call } = this.#asked(chain);
    if (!call || !this.#isSure(chain.from)) return;
    while ((this.#around.at(-1)?.to ?? Infinity) <= chain.from) this.#around.pop();
    const args = this.parts(call.from);
    if (!this.#isGiven(chain, args)) return;
    if (!this.#defines(chain, args)) {
      this.#tell(chain, this.#asRun(way, args), []);
      return;
    }
    const one: Defined = { ...call, args, ...this.#titled(chain, args) };
    const its = way ?? this.#byOptions(args) ?? this.#byBody(one);
    this.#tell(chain, its, [one.title], !one.isHook);
    one.isOff = this.#around.at(-1)?.isOff === true || (its?.how === "skip" && its.sure);
    this.#around.push(one);
  }

  /** Notes what was found of a test, or of what is around it. */
  #tell({ from }: Chain, way: Way | undefined, title: string[], isTest = false): void {
    const path = [
      ...this.#around.filter(({ isHook }) => !isHook).map((one) => one.title),
      ...title,
    ];
    const line = this.tokens[from]?.line ?? 1;
    if (way) this.tests.off.push({ path: path.length ? path : [ALL], line, ...way });
    else if (isTest && !this.#around.at(-1)?.isOff) this.tests.on.push(path);
  }

  /** Whether `fit` and `xit` are a test runner's: with something for it to run. */
  #isGiven({ root }: Chain, [, ...rest]: Span[]): boolean {
    const isRun = (one: Span) =>
      this.#bodyOf(one) !== undefined ||
      (one.to - one.from === 1 && this.tokens[one.from]?.kind === "name");
    return !OFF_BY_NAME.has(root) || rest.some(isRun);
  }

  /** Playwright's `test.skip()`, for the test or the file it is in, whatever holds. */
  #asRun(way: Way | undefined, [when]: Span[]): Way | undefined {
    const isAsked = way?.how === "skip" || way?.how === "fails";
    return isAsked && (!when || this.holds(when) === true) ? way : undefined;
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
  #asked({ root, links }: Chain): { way?: Way | undefined; call?: Span } {
    const at = links.findIndex(
      (one, n) => "call" in one && !MAKES.includes(nameOf(links[n - 1]) ?? ""),
    );
    const [until, last] = [links.slice(0, at), links[at]];
    const names = until.flatMap((one) => nameOf(one) ?? []);
    if (!last || !("call" in last) || !names.every((name) => KNOWN.has(name))) return {};
    const off = until.map((one, n) =>
      "call" in one ? this.#isOffWhen(nameOf(until[n - 1]) ?? "", one.call) : false,
    );
    const how = OFF_BY_NAME.get(root);
    const way = wayOf([...names, ...(how ? [how] : []), ...(off.includes(true) ? ["skip"] : [])]);
    const maybe = off.includes("unsure") ? { how: "skip" as const, sure: false } : undefined;
    return { way: way ?? maybe, call: last.call };
  }

  /** `skipIf(true)`, `runIf(false)`. */
  #isOffWhen(name: string, call: Span): Held {
    const [when] = this.parts(call.from);
    if (!when || !/^(?:skipIf|runIf)$/.test(name)) return false;
    const holds = this.holds(when);
    return typeof holds === "boolean" ? holds === (name === "skipIf") : holds;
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
  #byOptions(args: Span[]): Way | undefined {
    const options = args.flatMap(({ from }) => (this.text(from) === "{" ? this.parts(from) : []));
    const all = options.map(({ from, to }) => ({
      name: (this.tokens[from]?.text ?? "").replace(/^["']|["']$/g, ""),
      holds: this.holds({ from: to - from > 2 ? from + 2 : from, to }),
    }));
    const by = (held: Held) =>
      wayOf(all.flatMap(({ name, holds }) => (holds === held ? name : [])));
    const maybe = by("unsure");
    return by(true) ?? (maybe && { ...maybe, sure: false });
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
  #byBody({ args, isHook }: Defined): Way | undefined {
    const [body] = args.flatMap((one) => this.#bodyOf(one) ?? []);
    if (!body) return undefined;
    const isBlock = this.text(body.from) === "{";
    for (let at = body.from; at < (isBlock ? body.to : body.from + 1); at += 1) {
      const how = this.#stopsAt(at, body, isHook);
      if (how && (!isBlock || this.#isSure(at, body.from))) return { how, sure: true };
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

  /** A `return` with more of the test after it, or one of nothing with nothing before it. */
  #returnsEarly(at: number, block: number): boolean {
    const one = this.tokens[at];
    if (one?.kind !== "name" || one.text !== "return") return false;
    // What a `try` ends with, before its `finally`.
    if (this.text(one.within - 1) === "try") return false;
    const end = this.#returned(at);
    const isNothing = end === at + 1 || /^(?:undefined|null)$/.test(this.text(at + 1));
    if (isNothing && at === block + 1 && end <= at + 2) return true;
    let next = end;
    while (/^[;}]$/.test(this.text(next)) && next < this.past(block)) next += 1;
    return next < this.past(block) && !HOISTED.test(this.text(next));
  }

  /** Where what the `return` at `at` answers ends. */
  #returned(at: number): number {
    let i = at + 1;
    if ((this.tokens[i]?.line ?? 0) > (this.tokens[at]?.line ?? 0)) return i;
    const goesOn = () => i > at + 1 && GOES_ON.test(this.text(i - 1));
    while (i < this.tokens.length && (!this.ends(i) || goesOn())) i = this.past(i) + 1;
    return i;
  }
}

/** The tests of a file. Throws where it can't read one. */
export const testsOf = (source: string): Tests => new TestFile(source).tests;
