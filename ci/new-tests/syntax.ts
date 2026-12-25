// Reads TypeScript's syntax, with the parser Vitest already brings: what the new-tests check needs
// to know about a test file without running it, and where the code under test can be broken.
import { parseAst } from "vitest/node";

export interface Node {
  type: string;
  start: number;
  end: number;
  [field: string]: unknown;
}

const isNode = (value: unknown): value is Node =>
  typeof (value as Node | null)?.type === "string" && typeof (value as Node).start === "number";

/** Every node of `source`, each before the ones inside it, read as what `file` is by its name: `<` starts markup
 * in all but plain TypeScript. A file that doesn't parse has none: running it says what is wrong with it. */
export function nodes(source: string, file: string): Node[] {
  const found: Node[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) visit(item);
    if (!isNode(value)) return;
    found.push(value);
    for (const child of Object.values(value)) visit(child);
  };
  try {
    visit(parseAst(source, { lang: /\.[cm]?ts$/.test(file) ? "ts" : "tsx" }));
  } catch {
    return [];
  }
  return found;
}

/** The name of a file of plain TypeScript, for one that has none here. */
const TS = "a.ts";

export const lineOf = (source: string, offset: number) =>
  source.slice(0, offset).split("\n").length;

/** The names in a call's callee: `it.only.each([1])` gives it, only, each. */
function names(callee: Node): string[] {
  if (callee.type === "Identifier") return [callee.name as string];
  if (callee.type === "CallExpression") return names(callee.callee as Node);
  if (callee.type === "TaggedTemplateExpression") return names(callee.tag as Node);
  if (callee.type !== "MemberExpression") return [];
  return [...names(callee.object as Node), ...names(callee.property as Node)];
}

/** A call that defines a test (`it`, `test`): where it is, its title, and all it says besides. */
export interface TestCall {
  start: number;
  end: number;
  title: string;
  body: string;
}

/** The calls in a test file that define tests. */
export function testCalls(source: string, file = TS): TestCall[] {
  return nodes(source, file).flatMap((node) => {
    if (node.type !== "CallExpression") return [];
    const [callee, args] = [node.callee as Node, node.arguments as Node[]];
    if (!/^(it|test)$/.test(names(callee)[0] ?? "") || args.length < 2) return [];
    const body =
      source.slice(callee.start, callee.end) + source.slice(args[0].end, args.at(-1)?.end);
    const title = source.slice(args[0].start, args[0].end);
    return [{ start: node.start, end: node.end, title, body: body.replace(/\s+/g, " ") }];
  });
}

/** `only: true` among a test's options. */
const focuses = ({ type, key, value }: Node) =>
  type === "Property" && (key as Node).name === "only" && (value as Node).value === true;

/** The lines where a test file is focused on some of its tests (`.only`, `{ only: true }`). */
export function focusedLines(source: string, file = TS): number[] {
  const focused = nodes(source, file).filter((node) => {
    if (node.type !== "CallExpression") return false;
    const called = names(node.callee as Node);
    if (!/^(it|test|describe|suite)$/.test(called[0] ?? "")) return false;
    const options = (node.arguments as Node[]).flatMap((arg) => (arg.properties as Node[]) ?? []);
    return called.includes("only") || options.some(focuses);
  });
  return [...new Set(focused.map((node) => lineOf(source, node.start)))];
}

/** A name a file takes from another by a relative import; `name` is null for the whole module.
 * `local` is what stands for it there: a name, `ns.name`, or an `import()`'s own path. */
export interface Import {
  from: string;
  name: string | null;
  local: string;
}

const nameOf = (node: Node) => String(node.name ?? node.value);

const WRAPPERS = ["AwaitExpression", "ChainExpression", "TSAsExpression", "TSNonNullExpression"];
/** What is inside an `await`, an `as` or a `!`. */
const bare = (node: Node | null): Node | null =>
  node && WRAPPERS.includes(node.type)
    ? bare((node.argument ?? node.expression) as Node | null)
    : node;

/** The file a module's source names, if it is a relative one. */
function relative(source: unknown): string | null {
  const text = source as Node | null;
  const [first] = (text?.quasis as Node[] | undefined) ?? [];
  const from = String(text?.value ?? (first?.value as { cooked?: string } | undefined)?.cooked);
  return from.startsWith(".") ? from : null;
}

/** The names a pattern or a name takes out of the module `from`, by what they are called after. */
function taken(target: Node, from: string): Import[] {
  if (target.type === "Identifier") return [{ from, name: null, local: nameOf(target) }];
  const parts = target.type === "ObjectPattern" ? (target.properties as Node[]) : [];
  return parts.flatMap(({ type, key, value, argument }) => {
    if (type === "RestElement") return taken(argument as Node, from);
    const to = value as Node;
    const local = (to.type === "AssignmentPattern" ? to.left : to) as Node;
    return local.type === "Identifier"
      ? [{ from, name: nameOf(key as Node), local: nameOf(local) }]
      : [];
  });
}

/** Where a value is given a name, or taken apart: `const a = b`, `a = b`, `b.then((a) => …)`. */
function given(node: Node): [Node, Node | null] | null {
  if (node.type === "VariableDeclarator") return [node.id as Node, bare(node.init as Node | null)];
  if (node.type === "AssignmentExpression") return [node.left as Node, bare(node.right as Node)];
  const callee = node.type === "CallExpression" ? (node.callee as Node) : null;
  if (callee?.type !== "MemberExpression" || nameOf(callee.property as Node) !== "then")
    return null;
  const [param] = ((node.arguments as Node[])[0]?.params as Node[] | undefined) ?? [];
  return param ? [param, bare(callee.object as Node)] : null;
}

/** What an `import … from` takes; types are nothing a test can run. */
function declared(node: Node): Import[] {
  const from = relative(node.source);
  if (node.importKind === "type" || !from) return [];
  return (node.specifiers as Node[]).map((one) => ({
    from,
    name: one.type === "ImportSpecifier" ? nameOf(one.imported as Node) : null,
    local: nameOf(one.local as Node),
  }));
}

/** Every name a file takes from its own project's: also through a whole module, and by `import()`. */
export function imports(source: string, file = TS): Import[] {
  const all = nodes(source, file);
  const found = all.flatMap((node) => {
    if (node.type === "ImportDeclaration") return declared(node);
    const from = node.type === "ImportExpression" ? relative(node.source) : null;
    return from ? [{ from, name: null, local: from }] : [];
  });
  /** The module a value is: an `import()`, or a name that stands for one. */
  const moduleOf = (value: Node | null): string | null => {
    if (value?.type === "ImportExpression") return relative(value.source);
    if (value?.type !== "Identifier") return null;
    const known = found.find((one) => one.name === null && one.local === nameOf(value));
    return known?.from ?? null;
  };
  for (const node of all) {
    const [target, value] = given(node) ?? [];
    const from = moduleOf(value ?? null);
    if (target && from) found.push(...taken(target, from));
  }
  const members = all.flatMap((node) => {
    const object = node.type === "MemberExpression" ? bare(node.object as Node) : null;
    const from = moduleOf(object);
    if (!object || !from) return [];
    const name = nameOf(node.property as Node);
    return [
      { from, name, local: object.type === "Identifier" ? `${nameOf(object)}.${name}` : name },
    ];
  });
  return [...found, ...members];
}

/** The names an `export` statement gives: what it declares, or lists in braces. */
function exportedBy({ declaration, specifiers }: Node): string[] {
  const declared = declaration as Node | null;
  const several = (declared?.declarations as Node[] | undefined) ?? (declared ? [declared] : []);
  return [
    ...several.map((one) => nameOf(one.id as Node)),
    ...(specifiers as Node[]).map((one) => nameOf(one.exported as Node)),
  ];
}

/** The names a module exports, or null when it passes on all of another's. */
export function exportsOf(source: string, file = TS): Set<string> | null {
  const all = nodes(source, file);
  if (all.some(({ type }) => type === "ExportAllDeclaration")) return null;
  return new Set(all.filter(({ type }) => type === "ExportNamedDeclaration").flatMap(exportedBy));
}
