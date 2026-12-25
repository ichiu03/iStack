// Which pstack runs work by: the newest one that was taken (newest.ts), or the copy iStack ships. And what
// the user is told of it.
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { PstackView, PstackWaiting } from "../api.ts";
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

/** The folder of one that was taken, while it is all there. */
async function wholeOf(home: string, row: Update | undefined): Promise<string | null> {
  if (!row) return null;
  const dir = folderOf(home, row.tree);
  return (await isWhole(dir, row.manifest)) ? dir : null;
}

/** The one a conversation began with, by its commit, while runs may still work by it. */
async function begun(rows: Update[], home: string, commit: string): Promise<string | null> {
  if (commit === (await readVendored()).commit) return PSTACK;
  const row = rows.find((one) => one.commit_id === commit && one.outcome === "taken");
  return wholeOf(home, row);
}

/**
 * The folder of the pstack a run works by: the last one taken, if all of it is there, else the one iStack ships.
 * One that goes on with a conversation keeps the one that began with, the commit `began`, while it can.
 */
export async function pstackInUse(storeFile: string, began?: string): Promise<string> {
  const [rows, home] = [await rowsIn(storeFile), pstackHome(storeFile)];
  const same = began === undefined ? null : await begun(rows, home, began);
  return same ?? (await wholeOf(home, taken(rows))) ?? PSTACK;
}

/** The one runs work by that isn't all there any more, to be got again. */
export async function damaged(storeFile: string): Promise<Update | null> {
  const row = taken(await rowsIn(storeFile));
  return row && !(await wholeOf(pstackHome(storeFile), row)) ? row : null;
}

/** Where it is kept since when no look at GitHub has worked; there is no such file while they do. */
const looksFile = (home: string) => join(home, "no-look.json");
/** How long none may work before the user is told. */
const SILENT_MS = 7 * 24 * 60 * 60_000;
/** What the user is told of that has for an id: no update's. */
export const NO_LOOK = 0;

const noLook = (home: string): Promise<{ since: string; last: string } | null> =>
  readFile(looksFile(home), "utf8")
    .then(JSON.parse)
    .catch(() => null); // there is none, or it was cut off

/** Notes that a look failed at `failed`, or, for null, that one worked or that the user has read that none does. */
export async function noteLook(home: string, failed: Date | null): Promise<void> {
  if (!failed) return rm(looksFile(home), { force: true });
  const last = failed.toISOString();
  const since = (await noLook(home))?.since ?? last;
  await mkdir(home, { recursive: true, mode: 0o700 });
  await writeFile(looksFile(home), JSON.stringify({ since, last }), { mode: 0o600 });
}

/** What to tell the user once no look has worked for long: runs may work by an old pstack. */
async function silence(home: string): Promise<PstackWaiting | null> {
  const none = await noLook(home);
  if (!none || Date.parse(none.last) - Date.parse(none.since) < SILENT_MS) return null;
  const day = new Date(none.since).toLocaleDateString("en-US", { month: "long", day: "numeric" });
  const why = [`iStack couldn't look for a newer pstack since ${day}`];
  return { id: NO_LOOK, version: "", usable: false, changed: "", why };
}

/** What the user is shown of it. */
export async function pstackView(storeFile: string): Promise<PstackView> {
  const rows = await rowsIn(storeFile);
  const dir = await wholeOf(pstackHome(storeFile), taken(rows));
  const used = dir ? taken(rows) : undefined;
  const { version, commit } = await readVendored(dir ?? PSTACK);
  const [last] = rows;
  const asks = last?.outcome === "waiting" || last?.outcome === "broken" ? last : null;
  const waiting = asks && {
    ...{ id: asks.id, version: asks.version, usable: asks.outcome === "waiting" },
    ...{ changed: asks.changed, why: asks.why },
  };
  return {
    ...{ id: used?.id ?? null, version, commit, changed: used?.changed ?? null },
    waiting: waiting ?? (await silence(pstackHome(storeFile))),
  };
}
