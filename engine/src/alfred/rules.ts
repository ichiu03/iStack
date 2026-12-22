// Alfred's rules, the same files the `/alfred` skill uses. In the packaged app they sit inside
// app.asar, which only this process can read (Electron's node:fs): no shell can run the script there
// and Claude Code can't read there. So they are read here, and the script gets a private copy.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { packageRoot } from "../registry.ts";

/** Everything read from the folder; package.json's electron-builder `files` must list each. */
export const RULE_FILES = [
  "SKILL.md",
  "ticket-schema.md",
  "readiness-checklist.md",
  "file-drafts.sh",
] as const;

export type Rules = Record<(typeof RULE_FILES)[number], string>;

/** The rules of the package the engine runs from: the repo, or app.asar in the packaged app. */
export const rulesPath = (engineDir: string) =>
  join(packageRoot(engineDir), ".claude", "skills", "alfred");

export async function readRules(dir: string): Promise<Rules> {
  const read = async (name: string) => [name, await readFile(join(dir, name), "utf8")];
  return Object.fromEntries(await Promise.all(RULE_FILES.map(read))) as Rules;
}

/** Copies the script, and the schema it reads beside it, to `dir`; answers the script's path. */
export async function placeScript(rules: Rules, dir: string): Promise<string> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const name of ["ticket-schema.md", "file-drafts.sh"] as const) {
    await writeFile(join(dir, name), rules[name], { mode: 0o600 });
  }
  return join(dir, "file-drafts.sh");
}
