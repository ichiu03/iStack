// What a run leaves in $EVIDENCE for a proof called `name`, as prove.ts does, with one output: shell for a
// pretend agent, which copies it there from a folder made for it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function leavesProof(folder: string, name: string): string {
  const dir = join(folder, name);
  mkdirSync(dir, { recursive: true });
  const step = { line: "node page.mjs", ok: true, answer: "" };
  const proof = {
    ...{ v: 1, name, at: "2026-12-24T08:00:00.000Z", commit: "", changed: false, steps: [step] },
    ...{ ok: true, files: [{ file: "output.txt", kind: "output", says: "" }] },
  };
  writeFileSync(join(dir, "proof.json"), JSON.stringify(proof));
  writeFileSync(join(dir, "output.txt"), "it says so\n");
  return `mkdir -p "$EVIDENCE" && cp -R '${dir}' "$EVIDENCE/"`;
}
