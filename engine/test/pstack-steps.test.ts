// The brief's comment step and decision log are pstack's own skills, in the run's copy of it, and
// the PR a run asks for links nothing private: with the real adapter and the fake claude.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { fakeRunGh, runWorld } from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { DECISIONS_LIMIT, decisionsFile } from "../src/conductor/decision-log.ts";
import { PSTACK, readVendored } from "../src/conductor/playbooks.ts";
import { pstackSteps, publicText } from "../src/conductor/pstack-steps.ts";

/** Text on one line, so a rule is found however it is wrapped. */
const flat = (text: string) => text.replace(/\s+/g, " ");
const LOG = "/runs/issue-7-1.log";
const STEPS = pstackSteps({ dir: "/pb", log: LOG, base: "abc123" });
const part = (heading: string) =>
  flat(STEPS.split(/^## /m).find((x) => x.startsWith(heading)) ?? "");

describe("the brief's steps", () => {
  it("lead only to files of the vendored copy", async () => {
    const { files } = await readVendored();
    const led = [...STEPS.matchAll(/`\/pb\/([^`]+)`/g)].map(([, path = ""]) => path);
    expect(led.sort()).toEqual([
      "agents/comment-sicko.md",
      "skills/no-comments/SKILL.md",
      "skills/show-me-your-work/SKILL.md",
      "skills/show-me-your-work/references/decision-log-template.tsv",
    ]);
    expect(led.filter((path) => !(path in files))).toEqual([]);
  });

  it("have the decision log kept pstack's way, where the engine reads it", () => {
    const log = part("As you work");
    for (const rule of [
      "Follow `/pb/skills/show-me-your-work/SKILL.md`",
      `The log is \`${decisionsFile(LOG)}\`: never in the clone, never committed`,
      "add each row as you decide, not at the end",
      "holds a secret",
      `over ${DECISIONS_LIMIT / 1024} KB`,
    ]) {
      expect(log).toContain(rule);
    }
  });

  it("have the comments dealt with before hand-in, on the run's own lines, waiting for nobody", () => {
    const step = part("Before you hand in");
    for (const rule of [
      "follow `/pb/skills/no-comments/SKILL.md`",
      "The scope is only the lines this run wrote: `git diff abc123`",
      "Its rules say what stays",
      "never wait for an answer",
      "list each comment it may not delete",
      "run your checks again and commit",
    ]) {
      expect(step).toContain(rule);
    }
  });

  it("have the PR link nothing private", () => {
    expect(part("The PR is public")).toContain("Link nothing only the user can open");
  });
});

describe("a PR's text", () => {
  it.each([
    ["see /w/c/src/a.ts:3", "see src/a.ts:3"],
    [`in ${homedir()}/notes`, "in ~/notes"],
    ["[the log](/Users/ann/runs/decisions.tsv)", "the log"],
    ["![a picture](/private/tmp/a.png)", "a picture"],
    ["[it](file:///tmp/x.md) and [app](http://localhost:3000/a)", "it and app"],
    ["[it](<~/a b.md>)", "it"],
    ["[docs](https://example.test/tmp/x) [here](docs/a.md)", null],
  ])("%s becomes public", (text, wanted) => {
    expect(publicText(text, "/w/c")).toBe(wanted ?? text);
  });
});

it("a run is briefed with the steps, and its PR goes out with no link to this machine", async () => {
  const w = await runWorld();
  const log = join(w.dir, "runs/issue-7-1.log");
  const worktree = join(w.dir, "work/owner/repo/issue-7-1");
  await mkdir(dirname(log));
  await mkdir(join(w.dir, "plan.json.outbox"));
  const body = `## What and why\nIt is in ${worktree}/a.md, [as decided](${log}).\n`;
  await writeFile(join(w.dir, "plan.json.outbox/pr-body.md"), body);
  const attempt = {
    ...{ repo: "owner/repo", number: 7, attempt: 1, branch: "istack/7/claude-code/1", log },
    ...{ worktree, model: "m", effort: "low", session: randomUUID(), fix_pr: null },
    ...{ minutes: 45, usd_budget: 10 },
  } as Attempt;
  const calls: string[][] = [];
  const gh = fakeRunGh(() => new Map(), w.prsFile, calls);
  const isolation = { mirrorsDir: join(w.dir, "mirrors"), workDir: join(w.dir, "work") };
  const run = claudeCode.run({
    deps: {
      isolation: { ...isolation, remote: () => w.origin },
      ...{ claudeProjects: w.claudeProjects, env: w.env, gh, graceMs: 300, fetchMs: 5_000 },
    },
    ...{ attempt, title: "It", body: "It.", engineFiles: [], hard: 1.5 },
    ...{ prices: async () => ({}) as never, login: async () => null, spent() {}, log() {} },
  });
  await (await run.start()).ended;
  await run.settle();
  const [call] = await w.calls();
  const dir = log.replace(/\.log$/, ".playbooks");
  const base = /The scope is only the lines this run wrote: `git diff ([0-9a-f]{40})`/;
  const [, commit = ""] = base.exec(call?.brief ?? "") ?? [];
  expect(call?.brief).toContain(pstackSteps({ dir, log, base: commit }));
  expect(
    (await readFile(join(dir, "agents/comment-sicko.md"))).equals(
      await readFile(join(PSTACK, "agents/comment-sicko.md")),
    ),
  ).toBe(true);

  await run.pr(true);
  const sent = await readFile(log.replace(/\.log$/, ".pr-body.md"), "utf8");
  expect(sent).toBe("## What and why\nIt is in a.md, as decided.\n\nCloses #7\n");
  await run.discard();
}, 30_000);
