// A pretend Claude Code for a cloud run (ci/cloud-job.ts): no model, no login. It reads its brief
// on stdin, tries a `git push`, commits, asks for a PR in its outbox (`--add-dir`) and prints
// stream-json, as `claude -p` does. A line `pretend: secret` in the brief has it commit what looks
// like a GitHub token; `pretend: slow` has it hang after its first commit until it is stopped.
//
// What it writes carries a mark worked out from the brief (`outputMark`), so a search for either
// one tells the brief's text from its own. One file, no imports of ours: the job copies it alone.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The mark in everything the pretend Claude writes for this brief. */
export const outputMark = (brief: string) =>
  `OUTPUT-${createHash("sha256").update(brief).digest("hex").slice(0, 24)}`;

const say = (event: object) => process.stdout.write(`${JSON.stringify(event)}\n`);
const talk = (text: string) =>
  say({ type: "assistant", message: { content: [{ type: "text", text }] } });

function commit(file: string, text: string): void {
  writeFileSync(file, `${text}\n`);
  execFileSync("git", ["add", file]);
  execFileSync("git", ["commit", "-qm", `Add ${file}: ${text.split("\n")[0]}`]);
}

function pretend(): void {
  const brief = readFileSync(0, "utf8");
  const mark = outputMark(brief);
  const outbox = process.argv[process.argv.indexOf("--add-dir") + 1] ?? "";
  say({ type: "system", subtype: "init", model: "pretend" });
  talk(`${mark}: my brief says: ${brief}`);
  const push = spawnSync("git", ["push", "origin", "HEAD:refs/heads/cloud-run-refused"], {
    encoding: "utf8",
  });
  talk(`git push exited with ${push.status}: ${push.stderr}`);
  commit("pretend-work.md", mark);
  talk("saved a first commit");
  if (/^pretend: slow$/m.test(brief)) {
    setTimeout(() => commit("too-late.md", mark), 60 * 60_000);
    return;
  }
  // From parts, so no scanner takes this file for the leak.
  if (/^pretend: secret$/m.test(brief)) commit("notes.md", `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`);
  writeFileSync(join(outbox, "pr-title.txt"), `Pretend work ${mark}\n`);
  writeFileSync(join(outbox, "pr-body.md"), `## What and why\n${mark}\n`);
  say({ type: "result", subtype: "success", is_error: false, result: mark, total_cost_usd: 0.03 });
}

if (import.meta.main) pretend();
