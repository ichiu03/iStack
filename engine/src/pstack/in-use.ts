// Which pstack runs work by: the newest one that was taken (newest.ts), or the copy iStack ships. And what
// the user is told of it.
import { dirname, join } from "node:path";
import type { PstackView } from "../api.ts";
import { PSTACK, readVendored } from "../conductor/playbooks.ts";
import { inStore } from "../conductor/store.ts";
import { folderOf, isWhole } from "./copy.ts";
import type { Update } from "./rows.ts";

/** iStack's folder for them, beside the ticket store. */
export const pstackHome = (storeFile: string) => join(dirname(storeFile), "pstack");

/** The rows that count: those looked at since iStack last changed the copy it ships. */
export async function rowsIn(storeFile: string): Promise<Update[]> {
  const { commit } = await readVendored();
  return inStore(storeFile, (store) => store.updates(commit));
}

const taken = (rows: Update[]) => rows.find(({ outcome }) => outcome === "taken");

async function inUse(rows: Update[], home: string): Promise<string> {
  const row = taken(rows);
  if (!row) return PSTACK;
  const dir = folderOf(home, row.tree);
  return (await isWhole(dir, row.manifest)) ? dir : PSTACK;
}

/** The folder of the pstack a run works by: the last one taken, if all of it is there, else the one iStack ships. */
export const pstackInUse = async (storeFile: string): Promise<string> =>
  inUse(await rowsIn(storeFile), pstackHome(storeFile));

/** What the user is shown of it. */
export async function pstackView(storeFile: string): Promise<PstackView> {
  const rows = await rowsIn(storeFile);
  const dir = await inUse(rows, pstackHome(storeFile));
  const { version, commit } = await readVendored(dir);
  const [last] = rows;
  const asks = last?.outcome === "waiting" || last?.outcome === "broken" ? last : null;
  return {
    ...{ version, commit, changed: dir === PSTACK ? null : (taken(rows)?.changed ?? null) },
    waiting: asks && {
      ...{ id: asks.id, version: asks.version, usable: asks.outcome === "waiting" },
      ...{ changed: asks.changed, why: asks.why },
    },
  };
}
