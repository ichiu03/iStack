// The `claude` that makes rough versions in tests (rough-claude-cli.ts), put in the place of another fake,
// which then answers all the rest; for the e2e tests too, so nothing here needs Vitest.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ClaudeTurn } from "./alfred-claude-cli.ts";
import type { ClaudeCall } from "./alfred-world.ts";
import type { RoughTurn } from "./rough-claude-cli.ts";

export const PAGE = "<h1>The wide list</h1><script>window.top.gone = 1</script>";
export const SAYS = "The wide list fits more. I would take it. It is a throwaway.";
export const LEARNED = "The wide list shows eight tickets at once, the narrow one five.";
export const ANSWER = { done: true, says: SAYS, learned: LEARNED };

/** Makes a copy of `repo` at `dir`, as far as a call's scripts can tell: a git folder with it as a remote. */
export async function callCopy(dir: string, repo: string): Promise<string> {
  await promisify(execFile)("git", ["init", "-q", dir]);
  const address = `https://me:not-a-login@github.com/${repo}.git`;
  await promisify(execFile)("git", ["-C", dir, "remote", "add", "origin", address]);
  return dir;
}

/** What one try of Alfred's does and says; by default he makes a page. */
export type Turn = ClaudeTurn & RoughTurn;

/** Puts the `claude` that makes rough versions in the place of Alfred's fake, in his fakes' folder. */
export async function roughClaude(dir: string, bin: string, turns: Turn[]) {
  const place = join(dir, "rough-turns");
  await mkdir(join(place, "rough"), { recursive: true });
  const put = (name: string, text: string) => writeFile(join(place, "rough", name), text);
  const plan = async (all: Turn[]) => {
    const whole = all.map((turn) => ({ files: { "index.html": PAGE }, answer: ANSWER, ...turn }));
    await put("files.json", JSON.stringify(whole));
    await put("answers.json", JSON.stringify(whole));
    await put("claude-calls.jsonl", "");
  };
  await plan(turns);
  const [node, own, other] = [
    process.execPath,
    join(import.meta.dirname, "rough-claude-cli.ts"),
    await readFile(join(bin, "claude"), "utf8"),
  ].map((text) => JSON.stringify(text));
  await writeFile(join(bin, "claude-alfred"), JSON.parse(other as string), { mode: 0o755 });
  const script = `#!/bin/sh
case "$*" in *'"learned"'*) exec ${node} ${own} ${JSON.stringify(place)} "$@" ;; esac
exec ${JSON.stringify(join(bin, "claude-alfred"))} "$@"
`;
  await writeFile(join(bin, "claude"), script, { mode: 0o755 });
  const lines = async (name: string) =>
    (await readFile(join(place, "rough", name), "utf8").catch(() => ""))
      .split("\n")
      .filter(Boolean);
  return {
    plan,
    /** How he was run, each time. */
    calls: async () =>
      (await lines("claude-calls.jsonl")).map((line) => JSON.parse(line) as ClaudeCall),
    /** The processes of those that hang. */
    pids: async () => (await lines("pids.txt")).flatMap((line) => line.split(" ").map(Number)),
  };
}
