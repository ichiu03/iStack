// A benchmark run in the container with the real Claude Code, its "model" a script
// (fake-anthropic.ts): no login and no spend. For tests and bench-host-check.ts.
import { execFileSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunRequest } from "../engine/src/bench/run-command.ts";
import { type BenchWorld, benchWorld } from "./bench-fake.ts";
import { type Answer, type FakeAnthropic, fakeAnthropic } from "./fake-anthropic.ts";

/** Shaped like no real token. */
export const TOKEN = "sk-test-not-a-real-token";

/** The attempt a prompt belongs to: its clone, its outbox and its run's folder. */
export interface Place {
  clone: string;
  box: string;
  run: string;
}

export interface RealRun {
  w: BenchWorld;
  api: FakeAnthropic;
  code: number;
  out: string;
  close(): Promise<void>;
}

export const bash = (command: string) => ({
  name: "Bash",
  input: { command, description: "a step" },
});
export const write = (file_path: string, content: string) => ({
  name: "Write",
  input: { file_path, content },
});
/** Asks for a PR in both arms' ways. */
export const askForPr = ({ box }: Place) =>
  ["pr.md", "pr-title.txt", "pr-body.md"].map((name) => write(`${box}/${name}`, "Fix add\n"));

/** A file read with the Read tool. */
export const read = (file_path: string) => ({ name: "Read", input: { file_path } });

/**
 * A review (engine/src/bench/judge.ts): it reads the diff and the code's src.js, then answers
 * `ship` only if both reads gave what the attempt committed (`fix` if either was refused).
 */
export function reviewScript(prompt: string, results: string[]): Answer[] {
  const folder = /In this folder, (\S+) \(/.exec(prompt)?.[1] ?? "";
  const code = /read-only: (\S+)/.exec(prompt)?.[1] ?? "";
  const [diff = "", src = ""] = results;
  const both = diff.includes("+exports.add = (a, b) => a + b;") && src.includes("a + b");
  const verdict = both ? "ship" : "fix";
  const summary = both ? "Read the diff and src.js." : "A read was refused.";
  return [
    read(`${folder}/diff.patch`),
    read(`${code}/src.js`),
    { name: "StructuredOutput", input: { verdict, findings: [], criteria: [], summary } },
  ];
}

/** One repeat of both arms on the fake case, each doing what `script` says; reviews reviewScript's. */
export async function runRealClaude(
  script: (place: Place, w: BenchWorld) => Answer[],
  request: (w: BenchWorld) => RunRequest = () => ({}),
): Promise<RealRun> {
  const w = await benchWorld({ lockfile: "packages: {}\n" });
  const api = await fakeAnthropic((prompt, results) => {
    if (prompt.includes("Review one attempt at the ticket")) return reviewScript(prompt, results);
    const box = /\/\S+\.out(?=\/)/.exec(prompt)?.[0] ?? "";
    const clone = box.replace("/attempts/", "/work/").replace(/\.out$/, "");
    return script({ box, clone, run: box.replace(/\/attempts\/.*/, "") }, w);
  });
  const real = execFileSync("sh", ["-c", "command -v claude"], { encoding: "utf8" }).trim();
  const settings = `ANTHROPIC_BASE_URL='${api.url}' CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`;
  const shim = `#!/bin/sh\nexport ${settings}\nexec '${real}' "$@"\n`;
  await writeFile(join(w.bin, "claude"), shim, { mode: 0o755 });
  w.env.CLAUDE_CODE_OAUTH_TOKEN = TOKEN;
  const { code, out } = await w.run({ repeats: 1, ...request(w) });
  return {
    ...{ w, api, code, out },
    close: async () => {
      await api.close();
      await w.close();
    },
  };
}
