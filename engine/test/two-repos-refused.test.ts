// Where the last guard between two repos stands (engine/src/private-names.ts): in the engine as it really runs,
// in Alfred's filing and his drafts of what agents report, in a cloud run's hand-in and in `pnpm review`. Each
// says why nothing was sent.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { alfredWorld, REPO, ticketBody } from "../../test-support/alfred-world.ts";
import { isAlive } from "../../test-support/alive.ts";
import { issue, world, writeWorld } from "../../test-support/github-fake.ts";
import { fakePrGh, prWorld, writes } from "../../test-support/github-pr-fake.ts";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import { problemsWorld, written } from "../../test-support/problems-world.ts";
import { originWithPr, PR_ROWS } from "../../test-support/review-fixtures.ts";
import { gitIn, runClone } from "../../test-support/run-clone.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import * as fake from "../../test-support/worker-fake.ts";
import { UNDO_MS } from "../src/api.ts";
import { approve, waitingOn } from "../src/conductor/approval.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import type { CloudResult } from "../src/conductor/cloud-result.ts";
import { pushWork } from "../src/conductor/cloud-run.ts";
import { routeTickets, routingInput } from "../src/conductor/route.ts";
import { openStore } from "../src/conductor/store.ts";
import { syncTickets } from "../src/conductor/sync.ts";
import { apart, NAMED } from "../src/private-names.ts";
import { readRepo } from "../src/registry.ts";
import { main } from "../src/review/review-cli.ts";

const SECOND = "octo/second";
const ENGINE = { timeout: 60_000 };
/** The check as an engine has it that is on `own` too, with GitHub saying the other is private. */
const names = (own = REPO) =>
  apart(
    async () => "private\n",
    async () => ({ own, others: [{ repo: SECOND, on: true }] }),
  );

const closing: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closing.splice(0)) await close();
});

/**
 * A real engine (main.ts) with these settings, on #7 that the user has approved, whose agent leaves `box` in
 * its outbox; the run once it has ended. With `odd` a line in the settings breaks while the agent works.
 */
async function ran(settings: string, box: Record<string, string> = {}, odd = false) {
  const w = await fake.runWorld();
  const repo = await readRepo(fake.REGISTRY);
  const file = (name: string) => join(w.dir, name);
  const issues = [issue(7, fake.DOCS_TICKET)];
  await writeWorld(file("world.json"), ...issues);
  await fake.fakeRunGhBin(w.bin, file("world.json"), w.prsFile, repo);
  await writeFile(file("settings"), settings);
  await mkdir(file("plan.json.outbox"));
  for (const [name, text] of Object.entries(box))
    await writeFile(file(`plan.json.outbox/${name}`), text);
  if (odd) await w.plan({ 7: ["held-pr"] });
  const inStore = <T>(work: Parameters<typeof storeAt<T>>[1]) =>
    storeAt(file("conductor.db"), work);
  const input = await routingInput(fake.REGISTRY, file("settings"));
  const gh = fake.fakeRunGh(() => world(...issues), w.prsFile, [], repo);
  const store = openStore(file("conductor.db"));
  await syncTickets(store, gh, repo, new Date());
  routeTickets(store, repo, input, new Date());
  const ticket = store.routedTicket(repo, 7);
  if (!ticket) throw new Error("no ticket #7");
  const { version } = waitingOn(store, ticket, input);
  approve(store, { repo, number: 7 }, version, input, new Date(Date.now() - UNDO_MS), true);
  store.close();
  const port = await freePort();
  const script = join(import.meta.dirname, "..", "src", "main.ts");
  const engine: ChildProcess = spawn(process.execPath, [script], {
    ...{ env: fake.engineEnv(w, port), stdio: ["ignore", "ignore", "pipe"] },
  });
  let said = "";
  engine.stderr?.on("data", (text) => {
    said += text;
  });
  closing.push(async () => {
    engine.kill("SIGKILL");
    for (const pid of await w.pids()) if (isAlive(pid)) process.kill(pid, "SIGKILL");
  });
  await expect
    .poll(() => engineHealth(port), { timeout: 15_000 })
    .toMatchObject({ pid: engine.pid });
  const attempt = () => inStore((s) => s.attempts(repo, 7)[0]);
  if (odd) {
    await expect.poll(async () => (await w.calls()).length, { timeout: 30_000 }).toBe(1);
    await writeFile(file("settings"), "repo.octo=on\n");
    await writeFile(file("plan.json.go"), "");
  }
  await expect.poll(() => attempt()?.ended_at ?? null, { timeout: 30_000 }).not.toBeNull();
  return { w, file, repo, attempt: attempt(), said: () => said };
}

it(
  "an engine opens no pull request that names the private repo, and says why, without its name",
  ENGINE,
  async () => {
    const body = `## What and why\nAs ${SECOND} has it.\n`;
    const { w, attempt } = await ran(`repo.${SECOND}=on\n`, { "pr-body.md": body });
    expect(attempt).toMatchObject({ outcome: "failed", pr: null });
    expect(attempt?.reason).toContain(
      `couldn't open its PR: its PR's title or body names ${NAMED}, so nothing was sent to GitHub`,
    );
    expect(attempt?.reason).not.toMatch(/octo|second/);
    expect(gitIn(w.origin, "branch", "--list", "istack/*")).toBe("");
  },
);

it(
  "an engine's worker may not read what is kept for the other repo, and its own folders stay open to it",
  ENGINE,
  async () => {
    const { w, file, repo, attempt } = await ran(`repo.${SECOND}=on\n`, {
      "pr-body.md": "Fixed.\n",
    });
    expect(attempt).toMatchObject({ outcome: "pr", reason: null });
    const [call] = await w.calls();
    const settings = call?.args[call.args.indexOf("--settings") + 1] ?? "{}";
    const { denyRead, allowRead } = JSON.parse(settings).sandbox.filesystem;
    // Whole, so that no repo is named: Claude Code tells the agent what it may not read.
    for (const place of ["work", "runs", "rough", "rough-asked", "calls", "agent-drafts.md"])
      expect(denyRead).toContain(file(place));
    for (const place of [file("rough.md"), await realpath(file("temp")), await realpath("/tmp")])
      expect(denyRead).toContain(place);
    expect(JSON.stringify(call)).not.toMatch(/octo\/second/);
    // What is allowed in a folder that is shut stays open: the sandbox's own rule for reading.
    const { worktree = "", log = "" } = attempt ?? {};
    const beside = ["out", "tmp", "playbooks"].map((end) => log.replace(/log$/, end));
    const claude = join(file("claude-temp"), basename(claudeTemp(attempt?.session ?? "")));
    expect(allowRead).toEqual(expect.arrayContaining([worktree, ...beside, claude]));
    for (const place of allowRead) expect(place).not.toBe(file("work"));
    expect(worktree.startsWith(file(`work/${repo}/`))).toBe(true);
  },
);

it(
  "an engine that can't read the settings' line on a repo starts no work, and says which line",
  ENGINE,
  async () => {
    const { w, attempt, said } = await ran(`voice=on\nrepo.${SECOND}=yes\n`);
    const why = "line 2 of the settings file turns its repo neither on nor off";
    expect(attempt).toMatchObject({ outcome: "unstarted", reason: expect.stringContaining(why) });
    expect(await w.calls()).toEqual([]);
    expect(said()).toContain(`${why}: one for another repo reads repo.<owner>/<name>=on, or =off`);
  },
);

it(
  "an engine writes nothing to GitHub once the line can't be read, whatever it was going to write",
  ENGINE,
  async () => {
    // Its agent says that the ticket can't be done, which puts a label on it.
    const going = ran(`repo.${SECOND}=on\n`, { "ticket-problem.md": "It names no page.\n" }, true);
    const { file, attempt, said } = await going;
    expect(attempt).toMatchObject({ outcome: "ticket_problem" });
    await expect
      .poll(said, { timeout: 15_000 })
      .toContain("Couldn't label #7: line 1 of the settings file");
    expect(await readFile(file("settings"), "utf8")).toBe("repo.octo=on\n");
  },
);

it(
  "a run whose work can't be sent for that isn't a failed try: it wasn't its fault",
  ENGINE,
  async () => {
    const { w, attempt } = await ran(`repo.${SECOND}=on\n`, { "pr-body.md": "Fixed.\n" }, true);
    expect(attempt).toMatchObject({ outcome: "outside", pr: null });
    expect(attempt?.reason).toContain("line 1 of the settings file names no GitHub repo");
    expect(gitIn(w.origin, "branch", "--list", "istack/*")).toBe("");
  },
);

it("Alfred files no ticket that names it, and says why", async () => {
  const draft = { title: "One", body: ticketBody({ Why: `${SECOND} has it.` }) };
  const answer = { say: "Here.", question: null, drafts: [draft] };
  const a = await alfredWorld([{ answer }]);
  await writeFile(a.file("settings"), `repo.${SECOND}=on\n`);
  closing.push(() => a.close());
  await a.say("one thing");
  const { now } = await a.fileIt();
  expect(now).toMatchObject({
    phase: "drafted",
    error: `Nothing was filed. A draft names ${NAMED}, so nothing was sent to GitHub.`,
  });
  expect(await a.count("issue create")).toBe(0);
});

it("nor does a draft of what an agent reported go to GitHub that names it", async () => {
  const x = await problemsWorld([{ answer: written({}, { Goal: `As ${SECOND}.` }) }]);
  await writeFile(x.file("settings"), `repo.${SECOND}=on\n`);
  closing.push(() => x.close());
  x.wrong();
  const draft = await x.yes(await x.first());
  expect(draft?.note).toBe(
    `Nothing was filed. A draft names ${NAMED}, so nothing was sent to GitHub.`,
  );
  expect(await x.count("issue edit")).toBe(0);
});

it("a cloud run hands in nothing that names it", ENGINE, async () => {
  const run = await runClone(REPO, "istack/7/claude-code/1");
  closing.push(() => run.close());
  run.clone.apart = () => names()(REPO);
  const result = {
    ...{ finished: true, exit: 0, problem: null, base: run.clone.base, tip: run.clone.base },
    ...{ branch: run.attempt.branch, pack: "", conversation: "" }, // its words are looked at first
    ...{ title: "One", body: `As ${SECOND}.`, agentSaysUsd: 0 },
  } as CloudResult;
  await expect(pushWork(run.clone, run.attempt, result, process.env)).rejects.toThrow(
    `its PR's title or body names ${NAMED}, so nothing was sent to GitHub`,
  );
  expect(run.refs().join()).not.toContain("istack/");
});

it(
  "`pnpm review --post` writes nothing while the settings' line on a repo can't be read",
  ENGINE,
  async () => {
    const root = await mkdtemp(join(tmpdir(), "istack-refused-"));
    const repo = await readRepo(fake.REGISTRY);
    const origin = await originWithPr(root, { "src/add.ts": "export const add = 1;\n" });
    const calls: string[][] = [];
    const pr = prWorld(repo, origin.head);
    pr.pr.body = PR_ROWS;
    vi.stubEnv("ISTACK_REMOTE_URL", origin.url);
    vi.stubEnv("ISTACK_SETTINGS", join(root, "settings"));
    closing.push(() => vi.unstubAllEnvs());
    await writeFile(join(root, "settings"), "repo.octo=on\n");
    const review = () => main(["--pr", "7", "--post"], fakePrGh(pr, calls));
    await expect(review()).rejects.toThrow("line 1 of the settings file names no GitHub repo");
    expect(writes(calls)).toEqual([]);
    await writeFile(join(root, "settings"), `repo.${SECOND}=on\n`);
    await expect(review()).resolves.toMatch(/Review comment created/);
  },
);
