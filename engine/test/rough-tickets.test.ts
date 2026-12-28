// What a ticket has of the rough versions it names: its line, a button for the user, a copy for the agent
// that builds it on this Mac, and the catch-up's word on those that ended while nobody was told.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET, fakeRunGh, type RunWorld, runWorld } from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { macNeed } from "../src/conductor/route.ts";
import { keepFiles, roughHome } from "../src/rough/kept.ts";
import { attached, forRun, ticketLine } from "../src/rough/on-ticket.ts";
import type { Rough } from "../src/rough/rows.ts";

const AT = "2026-12-21T10:00:00.000Z";
const LEARNED = "The wide list shows eight tickets at once.";
const rough = (id: string, over: Partial<Rough> = {}): Rough => ({
  ...{ id, repo: FAKE_REPO, kind: "sketch", title: "The board's list", ask: "Private words." },
  ...{ on_call: true, at: AT, state: "done", ended: AT, says: "Take the wide one.", note: null },
  ...{ learned: LEARNED, page: true, seen: false, slept: false, tries: 1, cuts: 0, misses: 0 },
  ...{ later: null, work: null, pid: null, pid_started: null, dir: null },
  ...{ owner_pid: 0, owner_started: "", ...over },
});
const ONE = "rough-0000000a";
const TWO = "rough-0000000b";
const LINE = `A rough version, to learn from and not to copy (\`${ONE}\`, kept on the user's Mac): ${LEARNED}`;

describe("a ticket", () => {
  let w: StartsWorld;
  afterEach(() => w.close());

  it("names what was made for it, and gives the user its page while it is there", async () => {
    const body = `### Why\n${LINE}\n\nMeasured (\`${TWO}\`): 3 s`;
    w = await startsWorld({ ...issue(7, DOCS_TICKET), body });
    expect((await w.shown(7)).rough).toBeUndefined();
    w.inStore((store) => {
      store.addRough(rough(ONE), AT);
      store.addRough(rough(TWO, { kind: "measure", page: false }), AT);
    });
    expect((await w.shown(7)).rough).toEqual([{ id: ONE, title: "The board's list" }]);
    // The agent that is to learn from it runs where it is: here, whatever the cloud could do.
    const need = () => w.inStore((store) => macNeed(store, { repo: FAKE_REPO, number: 7 }));
    expect(need()).toEqual({ why: "the rough version it names" });
    // Its run is given that one, as the engine has it.
    const home = roughHome(w.file("settings"));
    await keepFiles(home, rough(ONE), [["index.html", Buffer.from("<b>wide</b>")]]);
    await w.start(7);
    const told = await w.runs[0]?.context.rough?.(w.file("copy"));
    expect(told).toContain(w.file(`copy/${ONE}`));
    expect(await readFile(w.file(`copy/${ONE}/index.html`), "utf8")).toBe("<b>wide</b>");
    w.inStore((store) => store.putRough(rough(ONE, { repo: "other/repo" }), AT));
    expect((await w.shown(7)).rough).toBeUndefined();
    expect(need()).toBeNull();
  });
});

describe("a draft", () => {
  const draft = (body: string) => ({ title: "It", type: "docs", body });

  it("gets the line of each that none names, at the end of the first one's Why", () => {
    const measured = rough(TWO, { kind: "measure", page: false, learned: "It takes 3 s." });
    const said = ticketLine(measured);
    expect(said).toBe(`Measured (\`${TWO}\`, kept on the user's Mac): It takes 3 s.`);
    const made = attached(
      [draft("### Goal\nIt.\n\n### Why\nSo.\n\n### Risk\nlow\n"), draft(`### Why\n${said}\n`)],
      [rough(ONE), measured],
    );
    expect(made.map(({ body }) => body)).toEqual([
      `### Goal\nIt.\n\n### Why\nSo.\n\n${LINE}\n\n### Risk\nlow\n`,
      `### Why\n${said}\n`,
    ]);
    expect(attached(made, [rough(ONE), measured])).toEqual(made);
    expect(attached([draft("### Why\nSo.")], [rough(ONE)])[0]?.body).toBe(
      `### Why\nSo.\n\n${LINE}\n`,
    );
    expect(attached([], [rough(ONE)])).toEqual([]);
  });
});

describe("the agent that builds the ticket", () => {
  let w: RunWorld;
  afterEach(() => rm(w.dir, { recursive: true, force: true }));

  it("gets a copy to read and never write, as a sketch and not as code, gone with its run", async () => {
    w = await runWorld();
    const home = roughHome(join(w.dir, "settings"));
    await keepFiles(home, rough(ONE), [["index.html", Buffer.from("<b>wide</b>")]]);
    const log = join(w.dir, "runs", "7-1.log");
    const attempt = {
      ...{ repo: "octo/demo", number: 7, attempt: 1, agent: "claude-code", session: randomUUID() },
      ...{ branch: "istack/7/claude-code/1", log, minutes: 5, fix_pr: null },
      ...{ worktree: join(w.dir, "work/octo/demo/issue-7-1"), usd_budget: 1 },
      ...{ model: "claude-sonnet-5-5", effort: "low" },
    } as Attempt;
    await mkdir(join(w.dir, "runs"));
    const isolation = { mirrorsDir: join(w.dir, "m"), workDir: join(w.dir, "work") };
    const run = claudeCode.run({
      ...{ attempt, hard: 1.5, title: "It", engineFiles: [], body: `### Why\n${LINE}` },
      deps: {
        isolation: { ...isolation, remote: () => w.origin },
        ...{ env: w.env, claudeProjects: w.claudeProjects, fetchMs: 5_000, graceMs: 300 },
        gh: fakeRunGh(() => new Map(), w.prsFile, []),
      },
      ...{ spent() {}, log() {}, login: async () => null, prices: async () => ({}) as never },
      // What the engine has for it (run.ts): the second one was never made here.
      rough: (dir) => forRun(home, [rough(ONE), rough(TWO)], dir),
    });
    await (await run.start()).ended;
    await run.settle();
    const place = log.replace(/\.log$/, `.playbooks/rough/${ONE}`);
    const [call] = await w.calls();
    const brief = call?.brief ?? "";
    expect(brief.replace(/\s+/g, " ")).toMatch(/Copy none of its code or files into the repo/);
    expect(brief).toContain(
      `- \`${ONE}\`, "The board's list": \`${place}\`. It showed: ${LEARNED}`,
    );
    expect(brief).not.toContain(TWO);
    expect(brief).not.toContain("Private words.");
    expect(await readFile(join(place, "index.html"), "utf8")).toBe("<b>wide</b>");
    expect((await stat(join(place, "index.html"))).mode & 0o222).toBe(0);
    const settings = JSON.parse(call?.args[(call?.args.indexOf("--settings") ?? 0) + 1] ?? "{}");
    expect(settings.sandbox.filesystem.denyWrite).toContain(
      join(log.replace(/\.log$/, ".playbooks")),
    );
    await run.discard();
    expect(existsSync(place)).toBe(false);
    expect(existsSync(join(home, ONE))).toBe(true);
  }, 30_000);
});

describe("the catch-up", () => {
  let m: MergeWorld;
  afterEach(() => m.close());

  it("tells once what ended while nobody was told, and why one can't go on", async () => {
    m = await mergeWorld([]);
    const now = m.w.inStore((store) => {
      const at = new Date(Date.now() - 60_000).toISOString();
      const slept = "This Mac slept while Alfred was at it, and it was cut off once before.";
      store.addRough(rough(ONE, { ended: at }), at);
      store.addRough(rough(TWO, { state: "failed", page: false, note: slept, ended: at }), at);
      store.addRough(rough("rough-0000000c", { seen: true, ended: at }), at);
      store.addRough(rough("rough-0000000d", { state: "building", ended: null }), at);
      store.addRough(rough("rough-0000000e", { state: "stopped", ended: at }), at);
      return { at, slept };
    });
    const report = await m.catchUp();
    const about = { kind: "sketch", title: "The board's list", at: now.at };
    expect(report.rough).toEqual([
      { ...about, id: ONE, page: true, state: "done", says: "Take the wide one." },
      { ...about, id: TWO, page: false, state: "failed", says: now.slept },
    ]);
    expect(report.empty).toBe(false);
    expect(report.summary).toContain(
      "1 rough version or measurement done; 1 rough version or measurement that can't go on",
    );
    const heard = (id: string) => m.w.inStore((store) => store.rough(id)?.seen);
    expect(heard(ONE)).toBe(false);
    await m.see(report);
    expect([heard(ONE), heard(TWO)]).toEqual([true, true]);
    const next = await m.catchUp();
    expect(next.rough).toBeUndefined();
    expect(next.empty).toBe(true);
  });
});
