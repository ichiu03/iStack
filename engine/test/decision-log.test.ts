// A run's decision log: kept with its attempt however the run ended, with no secret and no path of
// this Mac, and never a reason for a run to fail. The worker here is held until a test ends it.
import { link, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { ROUTES, type RunDecisions, UNDO_MS } from "../src/api.ts";
import { DECISIONS_LIMIT, decisionsFile } from "../src/conductor/decision-log.ts";
import { PSTACK } from "../src/conductor/playbooks.ts";
import type { WorkerAdapter } from "../src/conductor/worker.ts";

let w: StartsWorld;
beforeEach(async () => {
  w = await startsWorld(issue(7, DOCS_TICKET));
});
afterEach(() => w.close());

const HEADER = await readFile(
  join(PSTACK, "skills/show-me-your-work/references/decision-log-template.tsv"),
  "utf8",
);
const row = (decision: string, more: string[] = []) =>
  ["2026-12-21T09:02:03Z", "build", decision, ...more].join("\t");
const GOOD = row("Read it once", ["Asking twice races", "src/a.ts:12", "Tests pass"]);
/** A GitHub-shaped token, built here so no scanner flags this file. */
const TOKEN = `gh${"p"}_${"A1b2C3d4E5".repeat(4)}`;

/** Starts #7, has its worker leave `text` as `leave` does, and answers its attempt. */
async function start(leave: (file: string) => Promise<unknown> = async () => {}) {
  await w.approve(7);
  w.pass(UNDO_MS);
  await w.poll();
  const context = w.runs.at(-1)?.context;
  if (!context) throw new Error("no run started");
  const file = decisionsFile(context.attempt.log);
  await mkdir(join(file, ".."), { recursive: true });
  await leave(file);
  return context.attempt;
}
const leaving = (text: string) => start((file) => writeFile(file, text));

const logs = () => w.get<RunDecisions[]>(`${ROUTES.conductorDecisions}?number=7`);
const onBoard = async () => (await w.shown(7)).decisions;

describe("a run's decision log", () => {
  it("has a row per decision, in pstack's columns, and opens from the ticket", async () => {
    expect(await onBoard()).toBeUndefined();
    await leaving(`${HEADER}${GOOD}\n${row("Keep the name", ["It is public", "", ""])}\n`);
    expect(await onBoard()).toBeUndefined(); // it is still being written
    expect(await logs()).toEqual([]);
    await w.end(7);
    expect(w.state(7)).toBe("in_review");
    expect(await onBoard()).toEqual({ kept: true, note: null });
    const when = { ts: "2026-12-21T09:02:03Z", phase: "build" };
    expect(await logs()).toEqual([
      {
        ...{ attempt: 1, note: null },
        rows: [
          {
            ...{ ...when, decision: "Read it once", why: "Asking twice races" },
            ...{ evidence: "src/a.ts:12", result: "Tests pass" },
          },
          { ...when, decision: "Keep the name", why: "It is public", evidence: "", result: "" },
        ],
      },
    ]);
  });

  it.each(["failed", "stopped"])("is kept of a run that %s", async (how) => {
    await leaving(`${HEADER}${GOOD}\n`);
    if (how === "failed") await w.end(7, "it broke");
    else await w.post(ROUTES.conductorStop, { repo: FAKE_REPO, number: 7 });
    expect(w.attempts(7)).toMatchObject([{ outcome: how, pr: null }]);
    expect(await onBoard()).toEqual({ kept: true, note: null });
    expect((await logs())[0]?.rows).toHaveLength(1);
  });

  const MISSING = "The run left none.";
  const UNREADABLE = "The one it left can't be read.";
  const SECRET = "The one it left holds something that looks like a password or a key.";
  it.each<[string, (file: string) => Promise<unknown>, string]>([
    ["is missing", async () => {}, MISSING],
    ["is empty", (file) => writeFile(file, HEADER), "The one it left is empty."],
    ["is broken", (file) => writeFile(file, "# Decisions\n- I read it once\n"), UNREADABLE],
    ["is a folder", (file) => mkdir(file), UNREADABLE],
    ["is a link to a file elsewhere", (file) => symlink(w.file("settings"), file), UNREADABLE],
    [
      "shares its data with a file elsewhere",
      async (file) => {
        await writeFile(`${file}.other`, `${HEADER}${GOOD}\n`);
        await link(`${file}.other`, file);
      },
      UNREADABLE,
    ],
    [
      "is huge",
      (file) =>
        writeFile(file, HEADER + `${GOOD}\n`.repeat(Math.ceil(DECISIONS_LIMIT / GOOD.length))),
      "The one it left was too long to keep.",
    ],
    [
      "holds a secret",
      (file) => writeFile(file, `${HEADER}${row("Log in", ["It asks", TOKEN, ""])}\n`),
      SECRET,
    ],
  ])("that %s fails nothing, and the ticket says there is none", async (_, leave, note) => {
    await start(leave);
    await w.end(7);
    expect(w.attempts(7)).toMatchObject([{ outcome: "pr", reason: null, pr: 107 }]);
    expect(w.state(7)).toBe("in_review");
    expect(await onBoard()).toEqual({ kept: false, note });
    expect(await logs()).toEqual([{ attempt: 1, rows: [], note }]);
    const kept = await readFile(w.file("conductor.db"), "latin1");
    expect(kept).not.toContain(TOKEN);
  });

  it("keeps the rows that can be read, and says how many lines can't", async () => {
    await leaving(`${HEADER}${GOOD}\nand then I\nwent on\n${HEADER}${GOOD}\n`);
    await w.end(7);
    const [log] = await logs();
    expect(log?.rows).toHaveLength(2);
    expect(log?.note).toBe("2 lines of it can't be read, so not every decision is here.");
    expect(await onBoard()).toEqual({ kept: true, note: null });
  });

  it("names no place on this Mac, and is only text", async () => {
    const clone = (await start()).worktree;
    const file = decisionsFile(w.attempts(7)[0]?.log ?? "");
    const cells = [`See ${homedir()}/notes.md`, `${clone}/src/a.ts:3, /Users/ann/x.txt`];
    await writeFile(file, `${row("Fix \u001b[31m\u202eit", [...cells, "https://x.test/a"])}\n`);
    await w.end(7);
    expect((await logs())[0]?.rows).toMatchObject([
      {
        ...{ decision: "Fix  [31m it", why: "See a local file" },
        ...{ evidence: "src/a.ts:3, a local file", result: "https://x.test/a" },
      },
    ]);
  });

  it("is kept for each run, the last one's first, and stays when a later run leaves none", async () => {
    await leaving(`${HEADER}${GOOD}\n`);
    await w.end(7, "it broke");
    await start();
    expect(await onBoard()).toEqual({ kept: true, note: null }); // the first run's, meanwhile
    await w.end(7, "it broke again");
    expect(await onBoard()).toEqual({ kept: true, note: null });
    expect((await logs()).map(({ attempt, rows }) => [attempt, rows.length])).toEqual([
      [2, 0],
      [1, 1],
    ]);
  });

  it("isn't spoken of for a run that couldn't start", async () => {
    const { deps } = w.runner;
    const adapters = (deps.adapters ?? []).map((one): WorkerAdapter => {
      const start = () => Promise.reject(new Error("no VM free"));
      return { ...one, run: (context) => ({ ...one.run(context), start }) };
    });
    Object.assign(deps, { adapters });
    await w.approve(7);
    w.pass(UNDO_MS);
    await w.poll();
    await w.runner.idle();
    expect(w.attempts(7)).toMatchObject([{ outcome: "unstarted" }]);
    expect(await onBoard()).toBeUndefined();
    expect(await logs()).toEqual([]);
  });

  it.each(["", "?number=0", "?number=x"])("is refused for no ticket (%s)", async (query) => {
    const answer = await w.get(`${ROUTES.conductorDecisions}${query}`);
    expect(answer).toEqual({ error: "number must be an issue number" });
  });
});
