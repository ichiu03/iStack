// Parts built side by side (engine/src/copies/copies.ts), as an agent has it done: the real Claude Code with a
// building run's own arguments, settings and sandbox, a pretend API and a made-up login.
//
//   node test-support/shown/copies-proof.ts
//
// It needs `claude`, `git` and `npm` on PATH and calls no model. Everything it makes is in one folder of its own in
// the home folder, and goes at the end; it reads nothing of ~/.claude or ~/.istack.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { linuxSandbox } from "../../engine/src/bench/container.ts";
import {
  claudeArgs,
  outbox,
  playbooksDir,
  sandboxFor,
} from "../../engine/src/conductor/claude-worker.ts";
import { copiesProgram, readCopiesTool } from "../../engine/src/conductor/copies-tool.ts";
import { placeFiles, placePlaybooks } from "../../engine/src/conductor/playbooks.ts";
import type { ToolCall } from "../fake-anthropic.ts";
import { madeUpRun } from "./made-up-run.ts";

const run = madeUpRun("istack-copies-proof");
const { repo, log, check } = run;
const playbooks = playbooksDir(log);
const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, { mode: 0o755 });
};
execFileSync("git", ["init", "--quiet", repo]);
const test = `import { existsSync, writeFileSync } from "node:fs";
writeFileSync("node_modules/ran", "");
console.log("sees " + ["api/two.txt", "ui/two.txt"].filter(existsSync).join(" "));
`;
put(
  join(repo, "package.json"),
  JSON.stringify({ type: "module", scripts: { test: "node test.mjs" } }),
);
put(join(repo, "test.mjs"), test);
for (const path of ["api/one.txt", "ui/one.txt"]) put(join(repo, path), "one\n");
put(join(repo, ".gitignore"), "node_modules\n");
put(join(repo, "node_modules/dep/index.js"), "");
git("add", ".");
git("-c", "user.name=proof", "-c", "user.email=proof@example.com", "commit", "-qm", "start");
put(join(run.tmp, "bin/pnpm"), '#!/bin/sh\nshift 2\nexec npm run --silent "$@"\n');
await placePlaybooks(playbooks);
await placeFiles(playbooks, await readCopiesTool({ dir: repo, log }, ["test"]));

const bash = (command: string): ToolCall => ({
  name: "Bash",
  input: { command, description: "a step" },
});
const copies = (words: string) => bash(`node "${copiesProgram(playbooks)}" ${words}`);
const of = (path: string) => join(outbox(log), "copies", path);
const write = (path: string): ToolCall => ({
  name: "Write",
  input: { file_path: path, content: "two\n" },
});
const joins = (name: string) => copies(`join ${name} --message "Add ${name}" --check "test"`);
const calls = [
  copies("make api=api ui=ui"),
  write(of("api/api/two.txt")),
  write(of("ui/ui/two.txt")),
  copies("run api test"),
  joins("api"),
  joins("ui"),
  copies("make api=api ui=ui"),
  write(of("ui/api/three.txt")),
  joins("ui"),
];
const made = sandboxFor(repo, run.tmp, [], [playbooks]);
const sandbox = process.platform === "linux" ? linuxSandbox(made, repo, existsSync) : made;
const said = await run.claude(
  claudeArgs(run.work, ["test"], sandbox, { playbooks, plugin: true }),
  calls,
);

check("the copies are made in the sandbox", said(0).includes("Made from"), said(0).slice(0, 1200));
check(
  "a helper's file tools write in them",
  existsSync(join(repo, "ui/two.txt")),
  said(1).slice(0, 90),
);
check("a check runs in one", said(3).includes("sees api/two.txt"), said(3).slice(0, 200));
check("one is joined", said(4).includes("Joined api"), said(4).slice(-200));
check("the next is checked on top of it", said(5).includes("sees api/two.txt ui/two.txt"));
check(
  "one that changed another's file is refused",
  said(8).includes("that aren't its own"),
  said(8),
);
check("the lead has one line of commits", git("log", "--format=%s") === "Add ui\nAdd api\nstart");
check("and nothing else in its folder", git("status", "--porcelain") === "");
check("its packages weren't written in", !existsSync(join(repo, "node_modules/ran")));
check("what is joined is whole", readFileSync(join(repo, "api/two.txt"), "utf8") === "two\n");
run.end();
