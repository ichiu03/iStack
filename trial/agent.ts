// A trial's agent, made up: it hands in a part, then says and commits the time every ten seconds.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const box = process.argv[process.argv.indexOf("--add-dir") + 1] ?? "";
const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trim();
const now = () => new Date().toISOString();
const add = (what: string) => {
  writeFileSync("trial.md", `${what}\n`);
  git("add", "trial.md");
  git("commit", "-qm", what);
};
add("Part 1");
mkdirSync(join(box, "pieces"), { recursive: true });
writeFileSync(join(box, "pieces", "1.json"), JSON.stringify({ commit: git("rev-parse", "HEAD"), title: "Part 1", body: "Made up.", checks: ["It is there"] }));
for (const until = Date.now() + 25 * 60_000; Date.now() < until; ) {
  add(`at ${now()}`);
  writeFileSync("half.md", `${now()}\n`);
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: `at ${now()}` }] } }));
  await sleep(10_000);
}
