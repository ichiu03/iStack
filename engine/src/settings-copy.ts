// Throwaway: a planted duplicate of settings.ts's readLines, to prove the duplicate check flags it.
import { readFile } from "node:fs/promises";

export async function readSettingsLines(file: string): Promise<string[]> {
  try {
    return (await readFile(file, "utf8")).split("\n").filter((line) => line !== "");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
