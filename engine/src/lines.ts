// Reading a line-based file the engine owns (settings, the ledger).
import { readFile } from "node:fs/promises";

/** The file's lines, blank ones included; [] when it doesn't exist. */
export async function readLines(file: string): Promise<string[]> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}
