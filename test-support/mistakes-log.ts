// A fake repo that keeps a log of mistakes, `docs/mistakes.md`, on its default branch.
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const LOG_HEAD =
  "# Mistakes\n\n| Date | What went wrong | Caught by | Check |\n|---|---|---|---|\n";

/** Commits the log with these rows in `checkout`, and pushes it. */
export async function pushLog(checkout: string, rows: string[]): Promise<void> {
  await mkdir(join(checkout, "docs"));
  await writeFile(join(checkout, "docs", "mistakes.md"), `${LOG_HEAD}${rows.join("\n")}\n`);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      ...{ cwd: checkout, stdio: "ignore" },
    });
  git("add", ".");
  git("commit", "-qm", "log");
  git("push", "-q", "origin", "main");
}
