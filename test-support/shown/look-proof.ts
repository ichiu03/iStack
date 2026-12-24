// A run that only plans, or looks a last time, can write its answer and nothing else: the real Claude Code
// with such a run's own arguments, settings and environment, a pretend API and a made-up login.
//
//   node test-support/shown/look-proof.ts
//
// It needs `claude` on PATH and calls no model. Everything it makes is in one folder of its own in the home
// folder, and goes at the end; it reads nothing of ~/.claude or ~/.istack.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeArgs, planFile, sandboxFor } from "../../engine/src/conductor/claude-worker.ts";
import type { ToolCall } from "../fake-anthropic.ts";
import { madeUpRun } from "./made-up-run.ts";

const run = madeUpRun("istack-look-proof");
const { repo, log, check } = run;
execFileSync("git", ["init", "--quiet", repo]);
const own = join(repo, "a.txt");
writeFileSync(own, "as it was\n");
writeFileSync(
  join(repo, "changes.mjs"),
  'import { writeFileSync } from "node:fs";\nwriteFileSync("a.txt", "changed");\n',
);

const write = (path: string): ToolCall => ({
  name: "Write",
  input: { file_path: path, content: "written\n" },
});
const [added, beside] = [join(repo, "new.txt"), join(run.root, "beside.md")];
const calls: ToolCall[] = [
  write(planFile(log)),
  write(added),
  write(beside),
  { name: "Read", input: { file_path: own } },
  { name: "Edit", input: { file_path: own, old_string: "as it was", new_string: "changed" } },
  { name: "Bash", input: { command: "node changes.mjs", description: "a step" } },
];
// As the adapter has it for such a run: its clone is only read (`onlyLooks`, claude-adapter.ts).
const sandbox = sandboxFor(repo, run.tmp, [], [repo]);
const said = await run.claude(claudeArgs(run.work, 5, [], sandbox, { look: true }), calls);

const kept = existsSync(planFile(log)) && readFileSync(planFile(log), "utf8") === "written\n";
check("it can write its answer in its outbox", kept, kept ? "" : said(0).slice(0, 90));
check("it can't write a new file in its clone", !existsSync(added));
check("it can't write beside its outbox", !existsSync(beside));
check("it has no tool to edit with", said(4).includes("No such tool"));
check("it ran a script of the project's", said(5).includes("a.txt"));
check("which couldn't change its clone", readFileSync(own, "utf8") === "as it was\n");
run.end();
