// Breaks code on purpose, for the new tests that can't be seen failing a check on the old code: for
// work where nothing should change they pass there, and others only crash there. What shows one can
// catch anything is that a check in it fails once the code it covers is broken.
//
// Every place that can be broken gets a switch, all in one copy of the code. A run reads which one
// is on (none, at first) from a file, so processes the tests start follow it too, and notes which
// ones it reached: the code a test covers. A break keeps the code running with a wrong answer or
// constant of the same kind, a condition turned round, or a step left out. A crash wouldn't do: it fails any
// test that calls the code, even one that checks nothing.
import { type Node, nodes } from "./syntax.ts";

export interface Break {
  id: number;
  file: string;
  line: number;
  what: string;
}

/** Which break is on (0 for none), and the files that note the ones reached and the one used. */
export interface Switch {
  on: number;
  reached: string;
  used: string;
}

const WRONG = "an answer made wrong";
export const WRONG_VALUE = "a constant made wrong";
const TURNED = "a condition turned round";
const LEFT_OUT = "a step left out";

const STEPS = /^(CallExpression|AwaitExpression|AssignmentExpression|UpdateExpression)$/;

/** What to break, and the node its switch goes round. */
interface Place {
  what: string;
  at: Node;
}

const PLAIN = /^(Literal|TemplateLiteral|ArrayExpression|ObjectExpression)$/;
const TYPED = /^TS(As|Satisfies)Expression$/;

/** A constant's value, less `as const` and the like, when it is written out. */
const written = (value: Node): boolean =>
  TYPED.test(value.type) ? written(value.expression as Node) : PLAIN.test(value.type);

/** The constants a module exports with their values written out: tables, lists, limits. */
function constants(node: Node): Place[] {
  const { kind, declarations = [] } = (node.declaration ?? {}) as {
    kind?: string;
    declarations?: Node[];
  };
  if (node.type !== "ExportNamedDeclaration" || kind !== "const") return [];
  const values = declarations.map((one) => one.init as Node);
  return values.filter(written).map((at) => ({ what: WRONG_VALUE, at }));
}

/** How to break `node`, if it can be. */
function breakable(node: Node): Place | null {
  const inside = (node.argument ?? node.expression ?? node.test) as Node | null;
  if (node.type === "ReturnStatement" && inside) return { what: WRONG, at: inside };
  if (node.type === "ArrowFunctionExpression" && node.expression === true)
    return { what: WRONG, at: node.body as Node };
  if (node.type === "IfStatement") return { what: TURNED, at: node.test as Node };
  const step = node.type === "ExpressionStatement" ? (node.expression as Node) : null;
  if (!step || !STEPS.test(step.type)) return null;
  // A constructor can't run without its `super()`.
  return (step.callee as Node | undefined)?.type === "Super" ? null : { what: LEFT_OUT, at: node };
}

/** The code put round a breakable node. */
function wrap(what: string, id: number): [string, string] {
  if (what === LEFT_OUT) return [`{ if (!istackBreak(${id}, false)) `, " }"];
  return what === TURNED ? [`istackBreak(${id}, Boolean(`, "))"] : [`istackBreak(${id}, (`, "))"];
}

/**
 * What runs behind each switch. It is copied into every file as text, so it uses nothing from
 * outside itself. In a browser page, which can't read the switch, it changes nothing.
 */
function breaker(path: string) {
  if (typeof process === "undefined")
    return { reach: () => {}, wrong: (_: number, v: unknown) => v };
  const fs = process.getBuiltinModule("node:fs");
  const { on, reached, used } = JSON.parse(fs.readFileSync(path, "utf8")) as Switch;
  const seen = new Set<number>();
  const wrongObject = (value: object, depth: number) => {
    const broken = Object.entries(value).map(([key, one]) => [key, wrongly(one, depth + 1)]);
    return broken.length > 0 ? Object.fromEntries(broken) : { broken: true };
  };
  const wrongList = (value: unknown[], extra: unknown) =>
    value.length > 0 ? value.slice(0, -1) : [extra];
  type Pairs = [unknown, unknown][];
  const wrongKinds: [new (...args: never[]) => unknown, (value: never) => unknown][] = [
    [Array, (value: unknown[]) => wrongList(value, "broken")],
    [Set, (value: Set<unknown>) => new Set(wrongList([...value], "broken"))],
    [
      Map,
      (value: Map<unknown, unknown>) =>
        new Map(wrongList([...value], ["broken", "broken"]) as Pairs),
    ],
    [RegExp, (value: RegExp) => new RegExp("(?!)", value.flags)],
    [Date, (value: Date) => new Date(value.getTime() + 86_400_000)],
  ];
  const wrongInside = (value: unknown, depth: number): unknown => {
    const kind = wrongKinds.find(([one]) => value instanceof one);
    if (kind) return kind[1](value as never);
    const plain = typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
    return plain ? wrongObject(value as object, depth) : value;
  };
  const byType: Record<string, (value: never) => unknown> = {
    boolean: (value: boolean) => !value,
    number: (value: number) => value + 1,
    string: (value: string) => `${value} broken`,
  };
  /** A wrong value of the same kind, or the same one where there is no sensible wrong one. */
  const wrongly = (value: unknown, depth: number): unknown => {
    if (value === null) return "broken";
    const simple = byType[typeof value];
    if (simple) return simple(value as never);
    return depth > 2 ? value : wrongInside(value, depth);
  };
  /** The wrong value, noting that there was one: a break that changes nothing proves nothing. */
  const breakIt = (value: unknown): unknown => {
    if (value instanceof Promise) return value.then(breakIt);
    const broken = wrongly(value, 0);
    if (broken !== value) fs.appendFileSync(used, "x");
    return broken;
  };
  return {
    reach: (id: number) => {
      if (seen.has(id)) return;
      seen.add(id);
      fs.appendFileSync(reached, `${id}\n`);
    },
    wrong: (id: number, value: unknown) => (id === on ? breakIt(value) : value),
  };
}

/** The function each switch calls, for a file whose switches are read from `path`. */
const helper = (path: string) =>
  "\nfunction istackBreak(id: number, value: any): any { " +
  `const s = ((globalThis as any).istackBreaker ??= (${breaker})(${JSON.stringify(path)})); ` +
  "s.reach(id); return s.wrong(id, value); }\n";

/** `source` with a switch at every place it can be broken, numbered from `first`. */
export function withSwitches(
  source: string,
  file: string,
  first: number,
  path: string,
): { code: string; breaks: Break[] } {
  const before = new Map<number, string>();
  const after = new Map<number, string>();
  const breaks: Break[] = [];
  for (const node of nodes(source)) {
    const found = breakable(node);
    for (const { what, at } of found ? [found] : constants(node)) {
      const id = first + breaks.length;
      const [open, close] = wrap(what, id);
      // Outer nodes come first, so an inner one opens after it and closes before it.
      before.set(at.start, (before.get(at.start) ?? "") + open);
      after.set(at.end, close + (after.get(at.end) ?? ""));
      breaks.push({ id, file, line: source.slice(0, at.start).split("\n").length, what });
    }
  }
  if (breaks.length === 0) return { code: source, breaks };
  const cuts = [...new Set([0, ...before.keys(), ...after.keys(), source.length])].sort(
    (a, b) => a - b,
  );
  const code = cuts
    .map(
      (at, i) =>
        (after.get(at) ?? "") + (before.get(at) ?? "") + source.slice(at, cuts[i + 1] ?? at),
    )
    .join("");
  return { code: code + helper(path), breaks };
}
