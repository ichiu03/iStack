// After a fetch, git may start `git maintenance` in the background, detached, so it outlives the
// command. A review copies the code into a throwaway repo and deletes its `.git` at once: with
// maintenance still writing there the delete fails (ENOTEMPTY) and the review is lost. So git must
// start none there. A `git` first on PATH has the real git name every process it starts.
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { benchWorld } from "../../test-support/bench-fake.ts";
import { originWithPr } from "../../test-support/review-fixtures.ts";
import { copyPr } from "../src/review/clone.ts";

const dirs: string[] = [];
afterEach(() =>
  Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))),
);

/** Puts a `git` in `bin` that traces commands whose arguments match the shell pattern `only`. */
async function tracedGit(bin: string, only: string) {
  const log = join(bin, "git-trace.jsonl");
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const trace = `case "$*" in ${only}) export GIT_TRACE2_EVENT='${log}';; esac`;
  await writeFile(join(bin, "git"), `#!/bin/sh\n${trace}\nexec '${real}' "$@"\n`, { mode: 0o755 });
  /** What the traced commands ran and what each started, as command lines. */
  return async () => {
    const events = (await readFile(log, "utf8")).split("\n").filter(Boolean);
    return events
      .map((line) => JSON.parse(line) as { event: string; argv?: string[] })
      .flatMap(({ event, argv }) =>
        event === "start" || event === "child_start" ? [(argv ?? []).join(" ")] : [],
      );
  };
}

const fetches = (ran: string[]) => ran.filter((line) => / fetch /.test(line));
const maintenance = (ran: string[]) => ran.filter((line) => /\bmaintenance run\b/.test(line));

it("copying a PR for its review leaves no git maintenance running", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "istack-maintenance-")));
  dirs.push(dir);
  const bin = join(dir, "bin");
  await mkdir(bin);
  const ran = await tracedGit(bin, "*");
  const origin = await originWithPr(dir, { "a.md": "a\n" });
  await copyPr({
    ...{ url: origin.url, pr: 7, baseRef: "main", defaultBranch: "main", head: origin.head },
    ...{ dir: join(dir, "copy"), env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } },
  });
  expect(fetches(await ran())).not.toEqual([]);
  expect(maintenance(await ran())).toEqual([]);
});

it("copying a benchmark attempt for its review leaves none running", async () => {
  const w = await benchWorld();
  dirs.push(w.dir);
  // Only the review's own git: the attempt's is its worker's, and grading's folder outlives it.
  const ran = await tracedGit(w.bin, "*istack-bench-reviews-*");
  await w.plan({ istack: ["fix"], control: ["fix"] });
  const { code, out } = await w.run({ repeats: 1 });
  await w.close();
  expect(code, out).toBe(0);
  expect(fetches(await ran())).not.toEqual([]);
  expect(maintenance(await ran())).toEqual([]);
}, 60_000);
