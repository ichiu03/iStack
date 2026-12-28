// Changes the user approved and what came after them, on a day the test names: tickets in a store, visits
// to their pages, and the default branch as a real repository a test commits to. No clock but the test's.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LookedAt } from "../engine/src/api.ts";
import { readHistory } from "../engine/src/conductor/history.ts";
import { openStore } from "../engine/src/conductor/store.ts";
import { git } from "./review-fixtures.ts";
import { seedRun } from "./review-seed.ts";

export const AT_REPO = "octo/demo";
const START = Date.parse("2026-11-01T12:00:00Z");
/** Day `n` of the test, at noon; day 0 is the first. */
export const day = (n: number) => new Date(START + n * 86_400_000);

export function approvalsWorld() {
  const dir = mkdtempSync(join(tmpdir(), "approvals-"));
  const storeFile = join(dir, "conductor.db");
  const store = openStore(storeFile);
  const mirror = join(dir, "mirrors", `${AT_REPO}.git`);
  const work = join(dir, "work");
  mkdirSync(work);
  mkdirSync(dirname(mirror), { recursive: true });
  git(dir, "init", "-q", "--bare", "-b", "main", mirror);
  git(work, "init", "-q", "-b", "main");

  /** Commits `files` on day `n`: all of each file's lines, null for a file that goes. */
  const commit = (n: number, message: string, files: Record<string, string[] | null>) => {
    for (const [name, lines] of Object.entries(files)) {
      if (lines) writeFileSync(join(work, name), lines.map((line) => `${line}\n`).join(""));
      else rmSync(join(work, name));
    }
    const at = day(n).toISOString();
    git(work, "add", "-A");
    const by = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    // git takes the time a commit is made from the environment alone.
    const env = { ...process.env, GIT_COMMITTER_DATE: at, GIT_CONFIG_GLOBAL: "/dev/null" };
    execFileSync("git", [...by, "commit", "-q", "--date", at, "-m", message], { cwd: work, env });
    git(work, "push", "-q", mirror, "main");
    return git(work, "rev-parse", "HEAD");
  };

  const key = (number: number) => ({ repo: AT_REPO, number });
  /** Ticket `number`, filed on day `n`, with its PR `number + 100` in review. */
  const file = (number: number, n: number, { type = "feature", body = "" } = {}) => {
    seedRun(store, { ...key(number), title: `T${number}`, at: day(n) }, dir, { pr: number + 100 });
    const labels = { type, risk: "low", size: "S", complexity: "low" };
    const facts = { ...key(number), title: `T${number}`, ...labels, github: "open" as const };
    store.upsert({ ...facts, filed_at: day(n).toISOString() }, day(n));
    store.setBody(AT_REPO, number, body);
    store.setState(AT_REPO, number, "in_review", day(n));
  };
  const merge = (number: number, n: number) => store.setState(AT_REPO, number, "merged", day(n));
  let visits = 0;
  const look = (number: number, n: number, minutes: number, more: Partial<LookedAt> = {}) => {
    visits += 1;
    const visit = { visit: `v${visits}`, pr: number + 100, waits: "check" as const, ...more };
    store.noteLook({ ...key(number), ...visit, ms: minutes * 60_000, at: day(n).toISOString() });
  };
  const places = { mirrorsDir: join(dir, "mirrors"), workDir: join(dir, "work") };
  return {
    ...{ dir, store, storeFile, commit, file, merge, look, key, places },
    /** Files ticket `number` on day `n`, and the user merges it that day. */
    approve: (number: number, n: number) => {
      file(number, n);
      merge(number, n);
    },
    history: (since: Date) => readHistory({ places, env: process.env, repo: AT_REPO }, since),
    close: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
