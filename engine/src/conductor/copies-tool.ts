// The command that has parts of a ticket built side by side (engine/src/copies/copies.ts), for a run: a copy beside
// its pstack, which its agents can read and never write, and told there of the run it is for. A copy, because in the
// packaged app the original is inside app.asar, which no other node reads.
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packageRoot } from "../registry.ts";
import { outbox } from "./claude-worker.ts";
import { isFolder, removeAll } from "./delete.ts";

const PROGRAM = join(packageRoot(import.meta.dirname), "engine/src/copies/copies.ts");

/** Where it is in a run's folder of playbooks. */
export const copiesProgram = (playbooks: string) => join(playbooks, "copies", "copies.ts");

/** Where a run's helpers have their copies: in its outbox, which its file tools and its shell may write as it is. */
const copiesDir = (log: string) => join(outbox(log), "copies");

/** Its files, by their paths in the folder of playbooks of a run with its clone in `dir`. */
export async function readCopiesTool(
  { dir, log }: { dir: string; log: string },
  scripts: string[],
): Promise<[path: string, text: string][]> {
  const places = { clone: dir, copies: copiesDir(log), scripts };
  return [
    ["copies/copies.ts", await readFile(PROGRAM, "utf8")],
    ["copies/package.json", '{"type":"module"}\n'], // else node looks for one further up, where it may not read
    ["copies/places.json", JSON.stringify(places)],
  ];
}

/** Deletes the copies of a run that has ended: what wasn't joined is done again. */
export async function dropCopies(log: string): Promise<void> {
  if (await isFolder(outbox(log))) await removeAll(copiesDir(log), { in: dirname(log) });
}
