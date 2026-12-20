// Reading a line-based file the engine owns (settings, the ledger, run logs).
import { open, readFile } from "node:fs/promises";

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

/** The last `lines` lines of a log, read from its end only; [] when it doesn't exist. */
export async function tail(file: string, lines = 40): Promise<string[]> {
  const handle = await open(file).catch(() => null);
  if (!handle) return [];
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, 64 * 1024);
    const { buffer } = await handle.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8").split("\n").filter(Boolean).slice(-lines);
  } finally {
    await handle.close();
  }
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
