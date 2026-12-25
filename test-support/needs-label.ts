// Whether changing one of the repo's own files is held for the user, for tests of the lists that say so.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { protectedChanges } from "../ci/test-guard.ts";
import { changeRisk } from "../engine/src/conductor/risk.ts";

/** How risky a change to `path` is, and whether it needs the user's label; throws for a file that isn't there. */
export async function changing(path: string): Promise<{ level: string | null; label: boolean }> {
  await readFile(join(import.meta.dirname, "..", path));
  const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
  return { level, label: protectedChanges(`M\0${path}\0`).length === 1 };
}
