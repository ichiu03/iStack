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

/** Every node of `source`, each before the ones inside it. A file that doesn't parse has none:
 * running it says what is wrong with it. */
export function nodes(source: string): Node[] {
  const found: Node[] = [];
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) visit(item);
    if (!isNode(value)) return;
    found.push(value);
    for (const child of Object.values(value)) visit(child);
  };
  try {
    visit(parseAst(source, { lang: "ts" }));
  } catch {
    return [];
  }
  return found;
}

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
export function testCalls(source: string): TestCall[] {
  return nodes(source).flatMap((node) => {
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
export function focusedLines(source: string): number[] {
  const focused = nodes(source).filter((node) => {
    if (node.type !== "CallExpression") return false;
    const called = names(node.callee as Node);
    if (!/^(it|test|describe|suite)$/.test(called[0] ?? "")) return false;
    const options = (node.arguments as Node[]).flatMap((arg) => (arg.properties as Node[]) ?? []);
    return called.includes("only") || options.some(focuses);
  });
  return [...new Set(focused.map((node) => lineOf(source, node.start)))];
}

/** A name a file takes from another by a relative import; `name` is null for the whole module. */
export interface Import {
  from: string;
  name: string | null;
  local: string;
}

const nameOf = (node: Node) => String(node.name ?? node.value);

export function imports(source: string): Import[] {
  return nodes(source).flatMap((node) => {
    const from = String((node.source as Node | null)?.value ?? "");
    if (node.type !== "ImportDeclaration" || node.importKind === "type" || !from.startsWith("."))
      return [];
    return (node.specifiers as Node[]).map((one) => ({
      from,
      name: one.type === "ImportSpecifier" ? nameOf(one.imported as Node) : null,
      local: nameOf(one.local as Node),
    }));
  });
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
export function exportsOf(source: string): Set<string> | null {
  const all = nodes(source);
  if (all.some(({ type }) => type === "ExportAllDeclaration")) return null;
  return new Set(all.filter(({ type }) => type === "ExportNamedDeclaration").flatMap(exportedBy));
}
