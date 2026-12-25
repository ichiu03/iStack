// The code a test file uses that the old code doesn't have, for work where nothing should change: a
// test of a module the change took out of another one can't run on the old code.
import { join } from "node:path/posix";
import { type Copies, isTestSide } from "./copies.ts";
import { exportsOf, type Import, imports } from "./syntax.ts";

/** What `one` names, if the old code hasn't got it: "src/parse.ts", "tax in src/price.ts". */
function newOne(copies: Copies, file: string, { from, name }: Import): string | null {
  const path = join(file, "..", from);
  if (isTestSide(path) || !copies.has("head", path)) return null;
  if (!copies.has("base", path)) return path;
  const [was, is] = (["base", "head"] as const).map((at) => exportsOf(copies.read(at, path), path));
  return name && was && is?.has(name) && !was.has(name) ? `${name} in ${path}` : null;
}

/** The new code a test file imports, by the name it uses for it there. */
export function newCode(copies: Copies, file: string, source: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const one of imports(source, file)) {
    const code = newOne(copies, file, one);
    if (code) found.set(one.local, code);
  }
  return found;
}
