// Merging by itself in real engines (engine/src/main.ts), with a fake gh on PATH: one that is killed
// while GitHub merges asked for it once, and the next one records it without asking again.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import { greenWorld, HEAD, prFakeBin } from "../../test-support/pr-fake.ts";
import { SEEDED_AT, seededReview, seedInReview } from "../../test-support/review-seed.ts";
import { switchReviews } from "../../test-support/review-world.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import { engineEnv, REGISTRY, runWorld } from "../../test-support/worker-fake.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import { readRepo } from "../src/registry.ts";

const TICKET = 7;
const PR = 107;
const running: { pid?: number }[] = [];

afterEach(() => {
  for (const { pid } of running.splice(0)) {
    try {
      if (pid) process.kill(pid, "SIGKILL");
    } catch {} // it has ended
  }
});

it("an engine killed as GitHub merges leaves the next one a merge to record, not to ask for", async () => {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  const repo = await readRepo(REGISTRY);
  await writeFile(file("agents.yaml"), switchReviews(await readFile(REGISTRY, "utf8"), true));
  await writeFile(file("settings"), "auto_merge=on\n");

  // GitHub: the PR passes everything; merging it takes effect at once, and gh never comes back.
  const green = greenWorld(repo);
  const open = {
    ...{
      ...green.pr,
      number: PR,
      baseRefName: "main",
      headRefName: `istack/${TICKET}/claude-code/1`,
    },
    ...{ state: "OPEN", isDraft: false, isCrossRepository: false },
    ...{ mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", labels: [], mergedAt: null },
  };
  // The issue, still wanted and low risk; the files the PR changes are none of the guard's.
  const labels = ["status:triage", "type:docs", "risk:low", "size:S", "complexity:low"];
  const issue = { state: "OPEN", createdAt: SEEDED_AT, updatedAt: SEEDED_AT, author: null };
  const issues = green.issues.map((one) => ({
    ...{ ...one, ...issue, labels: labels.map((name) => ({ name })) },
  }));
  await prFakeBin(file("fake"), file("world.json"), { ...green, issues, pr: open });
  await writeFile(
    file("merged.json"),
    JSON.stringify({ ...green, issues, pr: { ...open, state: "MERGED", mergedAt: "MERGED_AT" } }),
  );
  const gh = `#!/bin/sh
case "$1 $2" in
  "pr merge") echo "$@" >> '${file("asked")}'
    sed "s/MERGED_AT/$(date -u +%Y-%m-%dT%H:%M:%SZ)/" '${file("merged.json")}' > '${file("world.tmp")}'
    mv '${file("world.tmp")}' '${file("world.json")}'
    echo $$ > '${file("pid.tmp")}'; mv '${file("pid.tmp")}' '${file("gh.pid")}'; exec sleep 600 ;;
  "api repos/${repo}") echo main ;;
  "api repos/${repo}/compare/"*) echo '{"behind_by":0,"total_commits":0,"commits":[],"merge_base_commit":{"sha":"${HEAD}","commit":{"tree":{"sha":"${HEAD}"}}}}' ;;
  "api --paginate") case "$*" in
    */pulls/${PR}/files*) echo '[[{"filename":"README.md","status":"modified"}]]' ;;
    */issues/${PR}/events*) echo '[[]]' ;;
    *) exec '${file("fake/gh")}' "$@" ;;
    esac ;;
  *) exec '${file("fake/gh")}' "$@" ;;
esac
`;
  await writeFile(file("gh.tmp"), gh, { mode: 0o755 });
  await rename(file("gh.tmp"), join(w.bin, "gh"));

  const inStore = <T>(work: (store: TicketStore) => T) => storeAt(file("conductor.db"), work);
  inStore((store) => {
    seedInReview(store, repo, w.dir, TICKET, "Make the thing work");
    const review = { ...seededReview(repo, TICKET, HEAD), base: "main" };
    store.startReview(review, 0);
    const ship = { verdict: "ship" as const, findings: [], criteria: [], summary: "Fine." };
    const by = { reviewedHead: HEAD, adapter: "fresh-agent", model: null, costUsd: 1, minutes: 1 };
    const end = { comment: "", usd: 1, ended_at: review.started_at };
    store.endReview(review, { ...end, result: { ...ship, ...by } });
  });
  const start = async (): Promise<ChildProcess> => {
    const port = await freePort();
    const env = { ...engineEnv(w, port), ISTACK_REGISTRY: file("agents.yaml") };
    const engine = spawn(process.execPath, [join(import.meta.dirname, "../src/main.ts")], {
      ...{ env, stdio: "ignore" },
    });
    running.push(engine);
    await expect
      .poll(async () => (await engineHealth(port))?.pid, { timeout: 15_000 })
      .toBe(engine.pid);
    return engine;
  };
  const merge = () => inStore((store) => store.merge(repo, PR));

  const first = await start();
  await expect.poll(() => existsSync(file("gh.pid")), { timeout: 20_000 }).toBe(true);
  running.push({ pid: Number(await readFile(file("gh.pid"), "utf8")) });
  const died = new Promise((done) => first.once("exit", done));
  first.kill("SIGKILL");
  await died;
  const left = merge();
  expect(left).toMatchObject({ state: "merging", head: HEAD });
  if (left) inStore((store) => store.putMerge({ ...left, next_at: left.claimed_at ?? "" })); // time passes

  await start();
  await expect.poll(() => merge()?.state, { timeout: 20_000 }).toBe("merged");
  expect(inStore((store) => store.ticket(repo, TICKET)?.state)).toBe("merged");
  const asked = `pr merge ${PR} --merge --match-head-commit ${HEAD} -R ${repo}\n`;
  expect(await readFile(file("asked"), "utf8")).toBe(asked);
}, 90_000);
