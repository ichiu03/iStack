// Rough versions and measurements: asked for on a call by a file, made by the engine by itself, and told
// once whatever becomes of the call, the engine or the Mac.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { LEARNED, PAGE, SAYS } from "../../test-support/rough-claude.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { Refusal } from "../src/conductor/store.ts";
import { ROUGH_LIMITS } from "../src/rough/rough.ts";
import type { Rough } from "../src/rough/rows.ts";

let x: RoughWorld;
afterEach(async () => {
  vi.restoreAllMocks();
  await x.close();
});

const HANG = { hang: true, files: {} };
const only = <T>(all: T[]): T => {
  expect(all).toHaveLength(1);
  return all[0] as T;
};
/** Waits until he and a child of his run. */
const runs = (n = 1) =>
  vi.waitFor(async () => expect(await x.claude.pids()).toHaveLength(2 * n), 10_000);
const spent = () => x.store((s) => s.spentSince("2000"));
const option = (args: string[], name: string) => args[args.indexOf(name) + 1] ?? "";

it("makes what a call asked for by itself, once the call is over, and keeps it on this Mac", async () => {
  x = await roughWorld();
  const id = await x.ask("--build", "The board's list", 'Wide, or "narrow"?');
  expect(await x.look()).toEqual([
    {
      ...{ id, kind: "sketch", title: "The board's list", state: "done", says: SAYS, note: null },
      ...{ page: true, on_call: true, at: x.clock.now.toISOString() },
    },
  ]);
  expect(await readFile(x.file(`rough/${id}/files/index.html`), "utf8")).toBe(PAGE);
  expect(await x.kept(id)).toEqual(["files", "files/index.html", "open.html"]);
  expect((await stat(x.file(`rough/${id}`))).mode & 0o777).toBe(0o700);
  expect(await readdir(x.file("rough-asked"))).toEqual([]);
  expect(x.rough.open({ id })).toEqual({ path: x.file(`rough/${id}/open.html`) });
  // The next call hears of it, with the ticket's line, though iStack is closed by then.
  const heard = (await x.say()).said;
  for (const part of [`## ${id}`, `> ${SAYS}`, `(\`${id}\`, kept on the user's Mac): ${LEARNED}`])
    expect(heard).toContain(part);
  const call = only(await x.claude.calls());
  expect(call.stdin).toContain('Wide, or \\"narrow\\"?');
  // What the ask said is in no file of the repo's, and what it cost counts toward the day.
  expect(spent()).toBeCloseTo(0.25);
});

it("gives him no network, no login, no web and a repo he can't change", async () => {
  x = await roughWorld();
  const id = await x.ask();
  await x.look();
  const { args, cwd, env, clone } = only(await x.claude.calls());
  const settings = JSON.parse(option(args, "--settings"));
  expect(settings.sandbox).toMatchObject({
    ...{ enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false },
    network: { allowedDomains: [] },
  });
  const repo = option(args, "--add-dir");
  expect(settings.sandbox.filesystem.denyWrite).toContain(repo);
  expect(settings.permissions).toMatchObject({
    ...{ blockReadsOutsideWorkingDirectories: true, blockWritesOutsideWorkingDirectories: true },
  });
  expect(option(args, "--tools")).toBe("Read,Glob,Grep,Write,Edit,Bash");
  expect(args).toContain("--restricted");
  expect(option(args, "--permission-mode")).toBe("dontAsk");
  const allowed = args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--disallowedTools"));
  expect(allowed).toEqual(["Edit(/**)", "Write(/**)", "Bash(node *)"]);
  expect(args.slice(args.indexOf("--disallowedTools"))).toContain(`Write(/${repo}/**)`);
  expect(option(args, "--max-budget-usd")).toBe("3.00");
  expect(env.filter((name) => /TOKEN|_KEY$|SECRET/.test(name))).toEqual([]);
  expect(clone).toContain(".istack");
  expect(cwd.startsWith(repo)).toBe(false);
  // pstack's own playbook, whole.
  const playbook = "vendor/pstack/skills/poteto-mode/playbooks/prototype.md";
  expect(option(args, "--append-system-prompt")).toContain(
    (await readFile(playbook, "utf8")).trim(),
  );
  // Its scratch folder is gone, and only what he made is kept.
  expect(existsSync(cwd)).toBe(false);
  expect(await x.kept(id)).not.toBeNull();
});

it("goes on with what is asked while iStack is closed, first asked first, one at a time", async () => {
  x = await roughWorld();
  await x.claude.plan([{ until: x.file("go") }, { files: { "time.mjs": "1" } }]);
  const [one, two] = [await x.ask(), await x.ask("--measure", "How long it takes", "The start.")];
  expect((await x.say("--stop", "rough-00000000")).said).toContain("iStack isn't open");
  await x.rough.poll();
  await x.rough.poll();
  expect(x.rough.look().rough.map(({ id, state }) => [id, state])).toEqual([
    [one, "building"],
    [two, "waiting"],
  ]);
  expect((await x.say()).said).toContain("goes on after the call");
  await writeFile(x.file("go"), "");
  await x.rough.idle();
  const all = await x.look();
  expect(all.map(({ id, state, page }) => [id, state, page])).toEqual([
    [one, "done", true],
    [two, "done", false],
  ]);
  expect((await x.say()).said).toContain(`Measured (\`${two}\`, kept on the user's Mac)`);
  expect(() => x.rough.open({ id: two })).toThrow("it has no page to open");
});

it("starts again by itself what iStack's closing cut off, and tells it the second time", async () => {
  x = await roughWorld([HANG]);
  const id = await x.ask();
  for (const [n, state, says] of [
    [1, "waiting", "iStack closed while Alfred was at it, so he starts it again."],
    [2, "failed", "it was cut off once before. Try it again, or let it go."],
  ] as const) {
    const engine = x.engine();
    await engine.poll();
    expect(only(engine.look().rough).state).toBe("building");
    await runs(n);
    await engine.stop();
    expect(x.row(id)).toMatchObject({ state, note: expect.stringContaining(says) });
  }
  await x.look();
  expect((await x.say()).said).toContain("can't go on");
  expect(await x.claude.calls()).toHaveLength(2);
  expect(await x.kept(id)).toBeNull();
});

it("ends what an engine that died left, its processes too, and makes it again", async () => {
  x = await roughWorld([HANG, {}]);
  const id = await x.ask();
  await x.engine().poll();
  await runs();
  const row = x.row(id) as Rough;
  const dir = row.dir as string;
  expect(existsSync(dir)).toBe(true);
  // As the engine that had it left it, had it died: this test's own can't write the end of it.
  const gone = { owner_pid: 999_999, owner_started: "then", work: randomUUID() };
  x.store((s) => s.putRough({ ...row, ...gone }, "now"));
  const [again] = await x.look();
  expect(again).toMatchObject({ id, state: "done" });
  expect((await x.claude.pids()).filter(isAlive)).toEqual([]);
  expect(existsSync(dir)).toBe(false);
  expect(x.row(id)?.tries).toBe(2);
});

it("notices that the Mac slept, starts it again once, and tells it when it happens twice", async () => {
  x = await roughWorld();
  const broken = { result: { is_error: true, subtype: "error_during_execution" } };
  await x.claude.plan([
    { ...broken, until: x.file("awake1") },
    { ...broken, until: x.file("awake2") },
  ]);
  const id = await x.ask();
  for (const [woke, state] of [
    ["awake1", "waiting"],
    ["awake2", "failed"],
  ] as const) {
    await x.rough.poll();
    expect(x.row(id)?.state).toBe("building");
    x.later(2 * 60 * 60_000);
    await writeFile(x.file(woke), "");
    await x.rough.idle();
    expect(x.row(id)).toMatchObject({
      state,
      note: expect.stringContaining("This Mac slept while Alfred was at it"),
    });
  }
  // One that the sleep didn't break is done, whatever the clock says.
  await x.claude.plan([{ until: x.file("awake3") }]);
  x.rough.say("again", { id });
  await x.rough.poll();
  x.later(2 * 60 * 60_000);
  await x.rough.poll();
  await writeFile(x.file("awake3"), "");
  await x.rough.idle();
  expect(x.row(id)).toMatchObject({ state: "done", note: null });
});

it("stops at its time and its money, and says so", async () => {
  x = await roughWorld([HANG], { limits: { ...ROUGH_LIMITS, ms: 1_500 } });
  const id = await x.ask();
  expect(only(await x.look())).toMatchObject({ id, state: "failed" });
  expect(x.row(id)?.note).toContain("Alfred couldn't finish it: it took longer than the");
  // Another try has a budget of its own, and what the first may have cost still counts.
  await x.claude.plan([{ usd: 3, result: { is_error: true, subtype: "error_max_budget_usd" } }]);
  x.rough.say("again", { id });
  expect(only(await x.look())).toMatchObject({ state: "failed", says: null });
  expect(spent()).toBeCloseTo(6);
});

it("waits for the daily limit, and says at once when one can never fit it", async () => {
  x = await roughWorld();
  x.spend(199);
  const id = await x.ask();
  const waits = only(await x.look());
  expect(waits.state).toBe("waiting");
  expect(waits.note).toMatch(/^Alfred makes it tomorrow: /);
  expect(await x.claude.calls()).toEqual([]);
  x.later(24 * 60 * 60_000);
  expect(only(await x.look()).state).toBe("done");
  const never = await x.ask();
  await x.look(x.engine({ limits: { ...ROUGH_LIMITS, usd: 300 } }));
  expect(x.row(never)?.state).toBe("failed");
  expect(x.row(never)?.note).toContain("It can't be made:");
  expect(x.row(id)?.state).toBe("done");
});

it("tries again by itself while GitHub is out of reach, and gives up in the end", async () => {
  x = await roughWorld([{}], { url: "/none/such/repo" });
  await x.ask();
  const first = only(await x.look());
  expect(first.state).toBe("waiting");
  expect(first.note).toMatch(/couldn't be read from GitHub.* iStack tries again by itself\.$/);
  expect(x.row(first.id)?.tries).toBe(1);
  for (let tries = 2; tries <= 12; tries++) {
    x.later(5 * 60_000);
    await x.look();
  }
  expect(x.row(first.id)).toMatchObject({ state: "failed", tries: 12 });
  expect(await x.claude.calls()).toEqual([]);
});

it("ends at the user's word, wherever they say it, and keeps nothing of it", async () => {
  x = await roughWorld([HANG]);
  const one = await x.ask();
  await x.rough.poll();
  await runs();
  const { dir } = x.row(one) ?? {};
  await x.say("--stop", one);
  await x.rough.poll();
  await x.rough.idle();
  expect(x.row(one)?.state).toBe("stopped");
  expect(existsSync(dir as string)).toBe(false);
  const two = await x.ask();
  await x.rough.poll();
  await runs(2);
  expect(x.rough.say("stop", { id: two })).toEqual({ rough: [] });
  await x.rough.idle();
  await x.rough.poll();
  expect((await x.say()).said).toBe("no rough versions");
  expect([await x.kept(one), await x.kept(two)]).toEqual([null, null]);
  expect((await x.claude.pids()).filter(isAlive)).toEqual([]);
  expect(() => x.rough.say("seen", { id: "rough-00000000" })).toThrow(Refusal);
  expect(() => x.rough.open({})).toThrow("there is no such rough version");
});

it("is told once: heard on a call or in the window, it is gone from there but not from its ticket", async () => {
  x = await roughWorld();
  const id = await x.ask();
  await x.look();
  await x.say("--seen", id);
  await x.rough.poll();
  expect(x.rough.look()).toEqual({ rough: [] });
  const heard = (await x.say()).said;
  expect(heard).toContain("The user has heard of it.");
  expect(heard).toContain(LEARNED);
  x.rough.say("stop", { id }); // one that is done stays, as a ticket may name it
  expect(x.rough.open({ id }).path).toContain(id);
  x.later(15 * 24 * 60 * 60_000);
  await x.rough.poll();
  expect((await x.say()).said).toBe("no rough versions");
});

it("keeps nothing it can't keep or say in public, and says why", async () => {
  x = await roughWorld();
  const token = `ghp_${"a1B2".repeat(9)}`;
  const answer = (over: object) => ({ done: true, says: SAYS, learned: LEARNED, ...over });
  const cases: [object, string][] = [
    [{ files: {} }, "he made no page to look at"],
    [{ answer: answer({ done: false, says: "It hangs on the font." }) }, "It hangs on the font."],
    [{ answer: answer({ learned: `It is ${token}` }) }, "looks like a secret"],
    [{ answer: answer({ learned: "It is in /srv/data/list" }) }, "names a place on this Mac"],
    [{ answer: answer({ learned: "" }) }, "didn't say what it showed"],
    [{ answer: { says: SAYS } }, "couldn't be read"],
    [{ files: { "index.html": "x".repeat(2 * 1024 * 1024 + 1) } }, "too big to keep"],
  ];
  for (const [turn, why] of cases) {
    await x.claude.plan([turn]);
    const id = await x.ask();
    await x.look();
    expect(x.row(id)).toMatchObject({ state: "failed", note: expect.stringContaining(why) });
    expect(await x.kept(id)).toBeNull();
    x.rough.say("stop", { id });
  }
  expect(await readdir(x.file("rough")).catch(() => [])).toEqual([]);
});

it("keeps only plain files, and never what a link points at", async () => {
  x = await roughWorld();
  await writeFile(x.file("private"), "the user's own");
  await x.claude.plan([
    { files: { "index.html": PAGE, "a/b.js": "1", ".hid": "1", link: `-> ${x.file("private")}` } },
  ]);
  const id = await x.ask();
  await x.look();
  expect(await x.kept(id)).toEqual([
    "files",
    "files/a",
    "files/a/b.js",
    "files/index.html",
    "open.html",
  ]);
});

it("makes nothing while Claude Code's sandbox is off", async () => {
  x = await roughWorld([{}], { sandbox: false });
  await x.ask();
  expect(only(await x.look())).toMatchObject({
    state: "failed",
    note: "It can't be made: Claude Code's sandbox is off on this Mac, and nothing is made outside it.",
  });
  expect(await x.claude.calls()).toEqual([]);
});

it("tells of an ask it can't read, and takes no file for one that isn't", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  x = await roughWorld();
  const folder = x.file("rough-asked");
  await mkdir(folder);
  const put = (name: string, text: string) => writeFile(join(folder, name), text);
  await put(
    "1.json",
    '{"id":"rough-00000001","does":"make","kind":"sketch","title":"No question"}',
  );
  await put("2.json", '{"id":"../../else","does":"make"}');
  await put("3.json", "{");
  await put(".ask.half", '{"id":"rough-0000');
  expect(await x.look()).toMatchObject([
    {
      id: "rough-00000001",
      state: "failed",
      note: expect.stringContaining("Ask Alfred for it again"),
    },
  ]);
  expect(await readdir(folder)).toEqual([".ask.half"]);
  expect(errors).toHaveBeenCalledTimes(2);
});
