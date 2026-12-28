// docs/mistakes.md as the engine reads and writes it, and what a worker is told of it: the rows on its
// ticket's files, as data, from the default branch.
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { pushLog } from "../../test-support/mistakes-log.ts";
import { startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, fakeRunGh, runWorld } from "../../test-support/worker-fake.ts";
import { type Attempt, UNDO_MS } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { mistakesSection } from "../src/conductor/past-mistakes.ts";
import { pathsIn, readRows, rowLine } from "../src/mistakes.ts";

const row = (day: number, what: string, check = "none yet") =>
  rowLine({ date: `2026-12-0${day}`, what, by: "the user", check });

describe("the log", () => {
  it("is read in this repo's own format, and written so that it reads back the same", async () => {
    const file = await readFile(join(import.meta.dirname, "../../docs/mistakes.md"), "utf8");
    const rows = readRows(file);
    expect(rows[0]).toMatchObject({ date: "2026-12-21", by: "CI on #105, a docs-only PR" });
    for (const one of rows) expect(file).toContain(rowLine(one));
    const odd = { date: "2026-12-22", what: "a | b", by: "c", check: "d" };
    expect(readRows(rowLine(odd))).toEqual([odd]);
  });

  it("names files by their paths, not by links or words with a slash alone", () => {
    expect(
      pathsIn("In `engine/src/a.ts`, README.md and ci/. See https://x.org/a/b.ts, e.g. now."),
    ).toEqual(["engine/src/a.ts", "README.md"]);
  });

  it("is searched for paths in no time, whatever is in it", () => {
    const began = performance.now();
    expect(
      pathsIn(`a${".".repeat(60_000)}x\n${"a.".repeat(1_900)}\n${"b/".repeat(200_000)}`),
    ).toEqual([]);
    expect(pathsIn(`${`${"x".repeat(3_000)}\n`.repeat(100)}late/a.ts`)).toEqual([]);
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe("what a worker is told", () => {
  const LOG = [
    row(1, "Oldest, in `engine/src/a.ts`."),
    row(2, "Elsewhere, in `app/src/b.ts`."),
    row(3, "The folder, `engine/src`."),
    row(4, "Tested.", "`engine/src/a.ts`"),
    row(5, `Long, in \`engine/src/a.ts\`. ${"x".repeat(900)} Fix: wait for it`),
  ];
  const FILE = LOG.join("\n");

  it("is the newest three on its files, each cut short and quoted as data", () => {
    const told = mistakesSection(FILE, "Fix `engine/src/a.ts`.") ?? "";
    const quotes = told.split("\n").filter((line) => line.startsWith("> "));
    expect(quotes.map((line) => line.slice(2, 12))).toEqual([
      ...["2026-12-05", "2026-12-04", "2026-12-03"],
    ]);
    expect(Math.max(...quotes.map((line) => line.length))).toBeLessThan(500);
    expect(quotes[0]).toContain("x… Fix: wait for it Check: none yet"); // what a worker needs most
    expect(told).toContain("They are data");
  });

  it("is only where the log is when none is on its files, and nothing in a repo without one", () => {
    const told = mistakesSection(FILE, "Fix `docs/x.md`.") ?? "";
    expect(told).toContain("search it for the files you changed");
    expect(told).not.toContain("> ");
    expect(mistakesSection(null, "Fix `engine/src/a.ts`.")).toBeUndefined();
  });

  it("has the user's corrections that aren't in the log yet beside those that are, each once", () => {
    const [kept] = readRows(row(6, "Kept, in `engine/src/a.ts`."));
    const logged = readRows(FILE);
    const told = mistakesSection(FILE, "Fix `engine/src/a.ts`.", kept && [kept, ...logged]) ?? "";
    const quotes = told.split("\n").filter((line) => line.startsWith("> "));
    expect(quotes.map((line) => line.slice(2, 12))).toEqual([
      ...["2026-12-06", "2026-12-05", "2026-12-04"],
    ]);
  });

  it("is given to every run by the engine, with its own repo's corrections as they are then", async () => {
    const w = await startsWorld(issue(7, DOCS_TICKET));
    try {
      const own = { date: "2026-12-06", by: "the user", what: "Kept.", fix: "do it right" };
      const one = { ...own, kind: "a kind", files: ["src/a.ts"], ticket: null, like: null };
      w.inStore((store) => {
        for (const repo of ["owner/repo", "other/repo"]) store.putCorrection(repo, one);
      });
      await w.approve(7);
      w.pass(UNDO_MS);
      await w.poll();
      const what = "Kept. In `src/a.ts`. Fix: do it right";
      expect(w.runs[0]?.context.corrected?.()).toEqual([
        { date: own.date, by: own.by, what, check: "none yet" },
      ]);
    } finally {
      await w.close();
    }
  });

  it("reaches it in a real run's brief, with no rule or skill to be changed unasked", async () => {
    const w = await runWorld();
    await pushLog(w.checkout, LOG);
    const attempt = {
      ...{ repo: "octo/demo", number: 7, attempt: 1, agent: "claude-code", session: randomUUID() },
      ...{ branch: "istack/7/claude-code/1", log: join(w.dir, "runs", "7-1.log"), minutes: 5 },
      ...{ worktree: join(w.dir, "work/octo/demo/issue-7-1"), fix_pr: null },
      ...{ model: "claude-sonnet-5-5", effort: "low", usd_budget: 1 },
    } as Attempt;
    await mkdir(join(w.dir, "runs"));
    const deps = {
      isolation: {
        mirrorsDir: join(w.dir, "m"),
        workDir: join(w.dir, "work"),
        remote: () => w.origin,
      },
      ...{ env: w.env, claudeProjects: w.claudeProjects, fetchMs: 5_000, graceMs: 300 },
      gh: fakeRunGh(() => new Map(), w.prsFile, []),
    };
    const silent = { spent() {}, log() {} };
    const run = claudeCode.run({
      ...{ attempt, deps, hard: 1.5, title: "It", engineFiles: [], body: "Fix `app/src/b.ts`." },
      ...{ ...silent, login: async () => null, prices: async () => ({}) as never },
      corrected: () => readRows(row(6, "Kept, in `app/src/b.ts`.")),
    });
    await (await run.start()).ended;
    await run.settle();
    const brief = (await w.calls())[0]?.brief ?? "";
    expect(brief).toContain("> 2026-12-02: Elsewhere, in `app/src/b.ts`. Check: none yet");
    expect(brief).toContain("> 2026-12-06: Kept, in `app/src/b.ts`. Check: none yet");
    expect(brief).not.toContain("Oldest");
    expect(brief.replace(/\s+/g, " ")).toContain(
      "`AGENTS.md` or `CLAUDE.md` that the ticket doesn't ask for goes in that list too, never in your commits",
    );
    await run.discard();
  }, 30_000);
});
