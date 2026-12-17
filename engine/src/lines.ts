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

/** A line of a small YAML file: `key: value` with its indent, or `key: null` for any other line. */
export type YamlLine = { number: number; raw: string } & (
  | { key: string; indent: number; value: string | undefined }
  | { key: null }
);

/** A YAML line without its comment or trailing space. */
export function uncomment(raw: string): string {
  return raw.replace(/(^|\s)#.*$/, "").trimEnd();
}

/**
 * The lines of a small, fixed-shape YAML file (the repo's `.istack/*.yaml`), blanks and comments
 * left out. The engine has no YAML dependency: each reader checks its own file's shape.
 */
export function yamlLines(text: string): YamlLine[] {
  const lines: YamlLine[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    const line = uncomment(raw);
    if (line === "") continue;
    const match = /^( *)([\w.-]+):(?: (.+))?$/.exec(line);
    const number = index + 1;
    if (!match) {
      lines.push({ number, raw, key: null });
      continue;
    }
    const [, indent = "", key = "", value] = match;
    lines.push({ number, raw, key, indent: indent.length, value });
  }
  return lines;
}

export function badYamlLine(file: string, line: YamlLine): Error {
  return new Error(`${file} line ${line.number}: can't read "${line.raw.trim()}"`);
}
