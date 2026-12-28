// Folders in folders, deeper than a path can name them: only a program that goes into each can make them.
import { spawn } from "node:child_process";
import { once } from "node:events";

const MAKES = `const { mkdirSync, writeFileSync } = require("node:fs");
const [, dir, folders, long] = process.argv;
const name = "d".repeat(Number(long));
process.chdir(dir);
for (let at = 0; at < Number(folders); at++) { mkdirSync(name); process.chdir(name); }
writeFileSync("work.md", "mine");`;

/** Makes that many in `dir`, each in the one before, named by `long` letters, with a file in the last. */
export async function deepFolders(dir: string, folders: number, long: number): Promise<void> {
  const args = ["-e", MAKES, dir, String(folders), String(long)];
  const made = spawn(process.execPath, args, { stdio: "inherit" });
  running.add(made);
  const [code] = await once(made, "exit");
  running.delete(made);
  if (code !== 0) throw new Error(`the folders weren't made (${code})`);
}

const running = new Set<ReturnType<typeof spawn>>();
/** Ends what still makes some, as when a test ran out of time. */
export function endDeep(): void {
  for (const one of running) one.kill("SIGKILL");
  running.clear();
}
