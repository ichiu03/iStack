// The `claude` that makes rough versions in tests (rough-world.ts): rough-claude-cli.ts <dir> <claude's
// arguments>. It writes the files `rough-files.json` has for this call where it is run, the last ones
// again when there are no more, waits for the test's go-ahead when that says so, and then answers from
// `<dir>/rough/` as Alfred's fake does. Any other call is that fake's own.
import { mkdirSync, readdirSync, readFileSync, symlinkSync, watch, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** What one call writes, by path; one whose text starts "-> " is a link to what follows. */
export interface RoughTurn {
  files?: Record<string, string>;
  /** Answers only once the test has made this file, given whole. */
  until?: string;
}

const [dir = "", ...args] = process.argv.slice(2);

/** Resolves once `file` is there. */
const there = (file: string) =>
  new Promise<void>((resolve) => {
    const look = () => {
      if (!readdirSync(dirname(file)).includes(basename(file))) return;
      seen.close();
      resolve();
    };
    const seen = watch(dirname(file), look);
    look();
  });

if (args.join(" ").includes('"learned"')) {
  const place = join(dir, "rough");
  const turns = JSON.parse(readFileSync(join(place, "files.json"), "utf8")) as RoughTurn[];
  const before = readFileSync(join(place, "claude-calls.jsonl"), "utf8").split("\n").length - 1;
  const turn = turns[Math.min(before, turns.length - 1)] ?? {};
  for (const [path, text] of Object.entries(turn.files ?? {})) {
    mkdirSync(dirname(path), { recursive: true });
    if (text.startsWith("-> ")) symlinkSync(text.slice(3), path);
    else writeFileSync(path, text);
  }
  if (turn.until) await there(turn.until);
  process.argv[2] = place;
}
await import("./alfred-claude-cli.ts");
