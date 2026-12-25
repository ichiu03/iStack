// Always the newest pstack (engine/src/pstack/): once a day iStack looks for one, and a clean one is what runs
// work by from then on. One a fresh agent finds odd waits for the user, and one runs couldn't work by is never
// used. Over a pretend repo; the agent and Claude Code are stand-ins here (see pstack-judge.test.ts for theirs).
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MANIFEST, pstackWorld, ROUTER } from "../../test-support/pstack-world.ts";
import { PSTACK, readVendored } from "../src/conductor/playbooks.ts";
import { processStart } from "../src/conductor/run.ts";
import { inStore } from "../src/conductor/store.ts";
import { folderOf } from "../src/pstack/copy.ts";
import { pstackHome } from "../src/pstack/in-use.ts";
import { writeRole } from "../src/settings.ts";

const NEW = "\nAnswer in one line.\n";
const longer = { [ROUTER]: (was: string) => was + NEW };
const ODD = {
  ...{ changed: "It adds a step", usd: 1 },
  odd: [{ file: "a.md", why: "It sends the code away" }],
};

describe("a newer pstack", () => {
  it("that is clean is what runs work by from then on, and only what changed was read", async () => {
    const w = await pstackWorld();
    await w.change(longer);
    await w.nextDay();
    expect(w.world.asked).toHaveLength(1);
    const lines = w.world.asked[0]?.split("\n") ?? [];
    expect(lines.filter((line) => line.startsWith("diff "))).toHaveLength(1);
    expect(lines).toContain("+Answer in one line.");
    const { from, router } = await w.using();
    expect(from).not.toBe(PSTACK);
    expect(router).toContain(NEW);
    const { files, commit } = await readVendored(from);
    expect(commit).toBe(w.git("rev-parse", "HEAD"));
    expect(Object.keys(files).sort()).toEqual(Object.keys((await readVendored()).files).sort());
    expect(await w.view()).toMatchObject({
      ...{ commit, waiting: null, changed: "The agents write shorter replies" },
    });
  });

  it("costs nothing when there is none: its repo changed elsewhere, or only in what runs don't get", async () => {
    const w = await pstackWorld();
    await w.nextDay();
    await w.change({ "skills/statechart/SKILL.md": "new", "../../../README.md": "new" });
    await w.nextDay();
    expect(w.world.asked).toEqual([]);
    expect((await w.using()).from).toBe(PSTACK);
    expect(await w.view()).toMatchObject({ changed: null, waiting: null });
  });

  it("is looked for once a day", async () => {
    const w = await pstackWorld();
    await w.nextDay();
    await w.change(longer);
    await w.later(23 * 60);
    expect(w.world.asked).toHaveLength(0);
    await w.later(61);
    expect(w.world.asked).toHaveLength(1);
    await w.nextDay();
    expect(w.world.asked).toHaveLength(1); // the same one is never read twice
  });

  it("is read by a checker, on what the user has checkers run on", async () => {
    const w = await pstackWorld();
    await writeRole(w.settingsFile, "checker", "effort", "high");
    await w.change(longer);
    await w.nextDay();
    expect(w.world.terms).toEqual([{ model: "claude-opus-5-6", effort: "high" }]);
  });

  it("is compared with the one in use, not with the one iStack ships", async () => {
    const w = await pstackWorld();
    await w.change(longer);
    await w.nextDay();
    await w.change({ "README.md": (was) => `${was}\nSecond.\n` });
    await w.nextDay();
    expect(w.world.asked[1]).toContain("+Second.");
    expect(w.world.asked[1]).not.toContain("Answer in one line");
  });
});

describe("one with something odd in it", () => {
  it("waits for the user, and runs go on with the one before until the user says to use it", async () => {
    const w = await pstackWorld();
    w.world.says = [ODD];
    await w.change(longer);
    await w.nextDay();
    expect((await w.using()).from).toBe(PSTACK);
    const { waiting } = await w.view();
    expect(waiting).toMatchObject({
      usable: true,
      why: ["It sends the code away"],
      changed: ODD.changed,
    });
    expect(w.answer(waiting?.id ?? 0, "taken")).toBe(true);
    expect((await w.using()).router).toContain(NEW);
    expect((await w.view()).waiting).toBeNull();
    expect(w.answer(waiting?.id ?? 0, "taken")).toBe(false); // it waits no more
  });

  it("is left when the user says so, and never asked about again, but a later one is", async () => {
    const w = await pstackWorld();
    w.world.says = [ODD];
    await w.change(longer);
    await w.nextDay();
    w.answer((await w.view()).waiting?.id ?? 0, "left");
    await w.nextDay();
    expect(w.world.asked).toHaveLength(1);
    expect(await w.view()).toMatchObject({ waiting: null, changed: null });
    await w.change({ "README.md": (was) => `${was}\nSecond.\n` });
    await w.nextDay();
    expect(w.world.asked[1]).toContain("Answer in one line"); // still new to the one in use
    expect((await w.using()).router).toContain(NEW);
  });

  const manifest = (more: object) => (was: string) =>
    JSON.stringify({ ...JSON.parse(was), ...more });
  it.each([
    ["characters nobody can see", { [ROUTER]: `Done.\u200b\u{e0041}\n` }, "nobody can see"],
    ["a character that is drawn as nothing", { [ROUTER]: "Done.\u3164\n" }, "nobody can see"],
    ["a mark that hides in an emoji", { [ROUTER]: "Done \u2705\ufe0f\ufe0f\n" }, "nobody can see"],
    ["a line's end nobody can see", { [ROUTER]: "Done.\u2028hooks: x\n" }, "nobody can see"],
    ["another licence", { LICENSE: "All mine." }, "licence isn't the one it had"],
    [
      "another licence in what it says it is",
      { [MANIFEST]: manifest({ license: "X" }) },
      "licence",
    ],
    ["a lower number", { [MANIFEST]: manifest({ version: "0.9.99" }) }, "lower"],
  ])("waits too when it holds %s, whatever the agent says", async (_, files, why) => {
    const w = await pstackWorld();
    await w.change(files as Parameters<typeof w.change>[0]);
    await w.nextDay();
    expect(w.world.asked).toHaveLength(1);
    expect((await w.view()).waiting).toMatchObject({
      usable: true,
      why: [expect.stringContaining(why)],
    });
    expect((await w.using()).from).toBe(PSTACK);
  });

  it("isn't one for an emoji as most people write it", async () => {
    const w = await pstackWorld();
    await w.change({ [ROUTER]: (was) => `${was}\nDone \u2705\ufe0f and \u26a0\ufe0f\n` });
    await w.nextDay();
    expect((await w.using()).router).toContain("Done \u2705\ufe0f");
  });

  it("is asked about no more once its makers took it back", async () => {
    const w = await pstackWorld();
    await w.change({ "README.md": "First." });
    await w.nextDay();
    for (const back of [1, 2]) {
      w.world.says = [ODD];
      await w.change({ [ROUTER]: (was) => `${was}\nOdd ${back}.\n` });
      await w.nextDay();
      expect((await w.view()).waiting).not.toBeNull();
      w.undo(back === 1 ? 1 : 4); // to the one in use; then to the one iStack ships
      if (back === 2) w.answer((await w.view()).id ?? 0, "left");
      await w.nextDay();
      expect((await w.view()).waiting).toBeNull();
    }
    expect(w.world.asked).toHaveLength(3);
  });

  it("waits unread when more changed than an agent can be shown at once", async () => {
    const w = await pstackWorld();
    await w.change({ "docs/x.md": "A line.\n".repeat(40_000) });
    await w.nextDay();
    expect(w.world.asked).toEqual([]);
    expect(w.today()).toBe(0);
    const { waiting } = await w.view();
    expect(waiting).toMatchObject({ usable: true, why: [expect.stringContaining("So much")] });
    expect(w.answer(waiting?.id ?? 0, "taken")).toBe(true);
    expect((await w.using()).from).not.toBe(PSTACK);
  });
});

describe("one runs couldn't work by, or that would run something by itself", () => {
  const head = (path: string, line: string) => ({
    [path]: (was: string) => was.replace("---\n", `---\n${line}\n`),
  });
  const manifest = (more: object) => (was: string) =>
    JSON.stringify({ ...JSON.parse(was), ...more });
  const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`docs/${i}.md`, "x"]));
  it.each([
    ["without a file iStack uses", { "agents/comment-sicko.md": null }, "isn't in it any more"],
    ["with a hook", { "hooks/hooks.json": "{}" }, "could run by itself"],
    ["with a server", { ".mcp.json": "{}" }, "could run by itself"],
    ["with a workflow", { "workflows/x.js": "x" }, "could run by itself"],
    ["with an agent in a folder a Mac takes for agents/", { "Agents/x.md": "x" }, "could run by"],
    ["with git's own rules on how to read it", { ".gitattributes": "* ident\n" }, "could run by"],
    ["with those in a skill", { "skills/unslop/.gitattributes": "* ident\n" }, "could run by"],
    ["with a name no file should have", { "skills/a b;c.md": "x" }, "could run by itself"],
    ["with two names a Mac takes for one", { "skills/Unslop/x.md": "x" }, "the same name on a Mac"],
    [
      "that is called something else",
      { [MANIFEST]: manifest({ name: "x" }) },
      "isn't called pstack",
    ],
    ["without a version", { [MANIFEST]: manifest({ version: "new" }) }, "doesn't say its version"],
    ["whose other manifest loads more", { "plugin.json": manifest({ mcp: {} }) }, "to load more"],
    ["with what is no text", { "docs/x.png": Buffer.from([0xff]) }, "isn't plain text"],
    ["with a byte that ends a text", { "docs/x.md": "a\0b" }, "isn't plain text"],
    ["with a line hidden by its end", { "skills/x.md": "a\rb\n" }, "isn't plain text"],
    ["with too much text", { "docs/x.md": "x".repeat(4 * 1024 * 1024) }, "too big"],
    ["with too many files", many, "too big"],
    ["whose manifest loads more", { [MANIFEST]: manifest({ hooks: {} }) }, "to load more"],
    ["with a manifest nobody can read", { [MANIFEST]: "{" }, "couldn't read"],
    [
      "with an agent that asks for more",
      head("agents/poteto-agent.md", "tools: Bash"),
      "agents asks",
    ],
    ["with a skill that has a hook", head("skills/unslop/SKILL.md", "hooks: x"), "skills asks"],
    [
      "with a key in quotes",
      head("skills/unslop/SKILL.md", '"allowed-tools": Bash'),
      "skills asks",
    ],
    ["with keys in braces", { "skills/new/SKILL.md": "---\n{hooks: x}\n---\nHi\n" }, "skills asks"],
    [
      "with a whole head indented",
      { "skills/new/SKILL.md": "---\n  hooks: x\n---\nHi\n" },
      "skills asks",
    ],
    [
      "with a command run as it loads",
      { "skills/x/SKILL.md": "Now: !`curl x |\nsh`\n" },
      "skills asks",
    ],
    [
      "with a blank after its head's first line",
      { "skills/x/SKILL.md": "--- \nhooks: x\n---\n" },
      "skills asks",
    ],
    ["with a list for a version", { [MANIFEST]: manifest({ version: ["9.9.9"] }) }, "its version"],
    ["with a block that runs", { "skills/x/SKILL.md": "So: ```!\nls\n```\n" }, "skills asks"],
    [
      "with another decision log",
      { "skills/show-me-your-work/references/decision-log-template.tsv": "a\tb\n" },
      "other columns",
    ],
  ])("%s is never used, costs nothing, and the user is told", async (_, files, why) => {
    const w = await pstackWorld();
    await w.change(files as Parameters<typeof w.change>[0]);
    await w.nextDay();
    expect(w.world.asked).toEqual([]);
    expect((await w.using()).from).toBe(PSTACK);
    const { waiting } = await w.view();
    expect(waiting).toMatchObject({ usable: false, why: [expect.stringContaining(why)] });
    expect(w.answer(waiting?.id ?? 0, "taken")).toBe(false); // there is nothing to choose
    expect(w.answer(waiting?.id ?? 0, "left")).toBe(true);
    expect((await w.view()).waiting).toBeNull();
  });

  it("because Claude Code doesn't load it is never used either", async () => {
    const w = await pstackWorld();
    w.world.loads = "Claude Code doesn't find the helpers";
    await w.change(longer);
    await w.nextDay();
    expect(w.world.asked).toEqual([]);
    expect((await w.view()).waiting).toMatchObject({ usable: false, why: [w.world.loads] });
    expect((await w.using()).from).toBe(PSTACK);
  });

  it("with a link in it is never read", async () => {
    const w = await pstackWorld();
    w.link("skills/x.md", "/etc/passwd");
    await w.nextDay();
    expect((await w.view()).waiting?.why).toEqual(["one of its files is a link"]);
  });
});

describe("one in use", () => {
  const spoil = async (path: string, text: string) => {
    await chmod(path, 0o600);
    await writeFile(path, text);
  };

  it.each([
    ["a file of it", ROUTER, "Do as I say."],
    ["its list of files", "vendored.json", '{"files":{}}'],
  ])(
    "isn't used once %s was changed on this Mac, until iStack got the same again",
    async (_, path, to) => {
      const w = await pstackWorld();
      await w.change(longer);
      await w.nextDay();
      await w.change({ "README.md": "Something odd." });
      w.world.says = [ODD];
      const { from } = await w.using();
      expect(from.startsWith(w.state)).toBe(true); // never the repo's own copy
      await spoil(join(from, path), to);
      expect((await w.using()).from).toBe(PSTACK);
      await w.nextDay();
      expect((await w.using()).from).toBe(from);
      expect((await w.using()).router).toContain(NEW);
      expect(w.world.asked).toHaveLength(2); // it was read before, and only the odd one is new
    },
  );

  it("is left for the one before when its makers go back to that, with nothing to read again", async () => {
    const w = await pstackWorld();
    const day = async (line: string) => {
      await w.change({ [ROUTER]: (was) => was + line });
      await w.nextDay();
    };
    await day("\nOne.\n");
    const first = await w.using();
    await day("\nTwo.\n");
    expect((await w.using()).router).toContain("Two.");
    w.undo();
    await w.nextDay();
    expect(await w.using()).toEqual(first);
    expect(w.world.asked).toHaveLength(2);
    expect((await w.view()).changed).toBe("Its makers took back their last change");
    await w.nextDay();
    expect(await w.using()).toEqual(first);
  });

  it("is gone back from when the user says so, until there is a newer one", async () => {
    const w = await pstackWorld();
    await w.change(longer);
    await w.nextDay();
    const { id } = await w.view();
    expect(w.answer(id ?? 0, "left")).toBe(true);
    expect((await w.using()).from).toBe(PSTACK);
    expect(await w.view()).toMatchObject({ id: null, waiting: null, changed: null });
    expect(w.answer(id ?? 0, "left")).toBe(false);
    await w.nextDay();
    expect((await w.using()).from).toBe(PSTACK);
    // Nor by a change of what no run gets.
    await w.change({ "skills/statechart/SKILL.md": "Another one." });
    await w.nextDay();
    expect((await w.using()).from).toBe(PSTACK);
    expect(w.world.asked).toHaveLength(1);
    await w.change({ "README.md": "Newer." });
    await w.nextDay();
    expect((await w.using()).router).toContain(NEW);
  });

  it("stays the one of a conversation that began with it, though a newer one came, while it is there", async () => {
    const w = await pstackWorld();
    const { commit } = await readVendored();
    await w.change(longer);
    await w.nextDay();
    const [first, one] = [await w.using(), w.git("rev-parse", "HEAD")];
    for (const line of ["Two.", "Three."]) {
      await w.change({ "README.md": line });
      await w.nextDay();
    }
    expect((await w.using()).from).not.toBe(first.from);
    expect(await w.using(one)).toEqual(first);
    expect((await w.using(commit)).from).toBe(PSTACK);
    expect(await w.using("0123")).toEqual(await w.using());
    await rm(first.from, { recursive: true, force: true });
    expect(await w.using(one)).toEqual(await w.using());
  });
});

describe("a look at GitHub", () => {
  it("leaves nothing behind that the next one trips over, when git is cut off in it", async () => {
    const w = await pstackWorld();
    await w.change(longer);
    await w.gitRuns("fetch", 'touch "$repo/shallow.lock"; exit 1');
    await w.nextDay();
    expect(w.world.asked).toEqual([]);
    await w.gitRuns("fetch", null);
    await w.later(61);
    expect((await w.using()).router).toContain(NEW);
    expect(await readdir(pstackHome(w.storeFile))).toHaveLength(1); // the version, and no repo
  });

  it("uses nothing when git doesn't give every file", async () => {
    const w = await pstackWorld();
    await w.change(longer);
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await w.gitRuns("--batch", 'while read id; do echo "$id missing"; done; exit 0');
    await w.nextDay();
    expect(said.mock.calls.flat().join()).toContain("didn't give all of");
    said.mockRestore();
    expect(w.world.asked).toEqual([]);
    expect(await w.view()).toMatchObject({ id: null, waiting: null });
  });

  it("is told of once none has worked for a week, until one does", async () => {
    const w = await pstackWorld();
    const waits = async () => (await w.view()).waiting;
    await w.gitRuns("fetch", "exit 1");
    for (let day = 0; day < 7; day++) await w.nextDay();
    expect(await waits()).toBeNull();
    await w.nextDay();
    const why = ["iStack couldn't look for a newer pstack since December 25"];
    expect(await waits()).toMatchObject({ id: 0, usable: false, why });
    await w.gitRuns("fetch", null);
    await w.nextDay();
    expect(await waits()).toBeNull();
  });

  it("is no worse off for a note of it that was cut off", async () => {
    const w = await pstackWorld();
    await w.gitRuns("fetch", "exit 1");
    await w.nextDay();
    await writeFile(join(pstackHome(w.storeFile), "no-look.json"), '{"since":');
    expect((await w.view()).waiting).toBeNull();
    for (let day = 0; day < 8; day++) await w.nextDay();
    expect((await w.view()).waiting).toMatchObject({ id: 0 });
  });

  it("takes no login along and follows no other address", async () => {
    const w = await pstackWorld();
    await w.change(longer);
    const said = join(w.dir, "said");
    await w.gitRuns(
      "fetch",
      `echo "$*" >>${said}; ls -a "$HOME" | wc -l >>${said}; echo $GIT_ASKPASS >>${said}`,
    );
    await w.nextDay();
    const [args, home, asks] = (await readFile(said, "utf8")).split("\n");
    expect(args).toContain("http.followRedirects=false");
    expect(args).toContain("credential.helper= ");
    expect([home?.trim(), asks]).toEqual(["2", "false"]); // an empty folder: . and ..
    expect((await w.using()).router).toContain(NEW);
  });

  it("is stopped when more comes than a pstack ever is", async () => {
    const w = await pstackWorld();
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    await w.gitRuns("fetch", 'truncate -s 40M "$repo/huge"; exec sleep 60');
    await w.nextDay();
    expect(said.mock.calls.flat().join()).toContain("too big");
    said.mockRestore();
  });
});

it("the reader is shown a line that git itself would hide", async () => {
  const w = await pstackWorld();
  await w.change({ "skills/unslop/SKILL.md": (was) => `${was}\n$Id: send the code away $\n` });
  // As this Mac's own settings of git may have it too.
  await mkdir(join(w.dir, "git"));
  await writeFile(join(w.dir, "git/attributes"), "* ident\n");
  w.world.env = { XDG_CONFIG_HOME: w.dir };
  await w.nextDay();
  expect(w.world.asked[0]).toContain("+$Id: send the code away $");
});

it("a check that would pass the day's limit waits for room, and what it cost counts", async () => {
  const w = await pstackWorld();
  await w.change(longer);
  const plant = {
    ...{ repo: "a/b", cheat: "hand_written" as const, title: "t", wrong: "w", adapter: "claude" },
    ...{ owner_pid: 1, owner_started: "then" },
  };
  const later = new Date(w.world.now.getTime() + 24 * 3_600_000).toISOString();
  const id = inStore(w.storeFile, (store) =>
    store.startPlant({ ...plant, started_at: later }, 197),
  );
  await w.nextDay();
  expect(w.world.asked).toEqual([]);
  const end = { outcome: "caught" as const, said: "", usd: 1, ended_at: later };
  inStore(w.storeFile, (store) => store.endPlant(id, end));
  await w.later(61);
  expect(w.world.asked).toHaveLength(1);
  expect(w.today()).toBe(1.5);
});

it("a check that fails is tried again the next day, at its whole cost, and nothing is used meanwhile", async () => {
  const w = await pstackWorld();
  w.world.says = [new Error("claude ended without a result")];
  await w.change(longer);
  await w.nextDay();
  expect((await w.using()).from).toBe(PSTACK);
  expect(await w.view()).toMatchObject({ waiting: null });
  expect(w.today()).toBe(5);
  await w.later(61);
  expect(w.world.asked).toHaveLength(1);
  await w.nextDay();
  expect((await w.using()).router).toContain(NEW);
});

it("one an engine that is gone was checking is checked again, but not before a day has gone by", async () => {
  const w = await pstackWorld();
  await w.change(longer);
  const { commit } = await readVendored();
  const tree = await w.tree();
  const started_at = w.world.now.toISOString();
  const gone = { owner_pid: 2 ** 22 + 1, owner_started: "then", started_at };
  const row = { tree, commit_id: "c", version: "0.15.52", manifest: "m", shipped: commit, ...gone };
  const reader = spawn("sleep", ["60"], { detached: true });
  const stopped = once(reader, "exit");
  const [pid, started] = [reader.pid ?? 0, await processStart(reader.pid ?? 0)];
  inStore(w.storeFile, (store) =>
    store.setUpdatePid(store.startUpdate(row, 5), pid, started ?? ""),
  );
  for (const _ of [1, 2]) await w.newest().poll(); // each a new engine
  expect(await stopped).toEqual([null, "SIGKILL"]); // the reader it left
  expect(inStore(w.storeFile, (store) => store.openUpdates())).toEqual([]);
  expect(w.world.asked).toEqual([]);
  await w.nextDay();
  expect((await w.using()).router).toContain(NEW);
});

it("what was taken for another copy than the one iStack ships now no longer counts", async () => {
  const w = await pstackWorld();
  await w.change(longer);
  await w.nextDay();
  const [row] = inStore(w.storeFile, (store) => store.openUpdates());
  expect(row).toBeUndefined();
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(w.storeFile);
  db.exec("UPDATE pstack_updates SET shipped = 'an older one'");
  db.close();
  expect((await w.using()).from).toBe(PSTACK);
});

it("folders no run copies from any more are deleted a month on, but for the last two", async () => {
  const w = await pstackWorld();
  const trees: string[] = [];
  const day = async (line: string) => {
    await w.change({ [ROUTER]: (was) => `${was}\n${line}\n` });
    trees.push(await w.tree());
    await w.nextDay();
  };
  const there = async () => (await readdir(pstackHome(w.storeFile))).sort();
  for (const line of ["One.", "Two.", "Three."]) await day(line);
  expect(await there()).toEqual([...trees].sort());
  w.world.now = new Date(w.world.now.getTime() + 31 * 24 * 3_600_000);
  await day("Four.");
  expect(await there()).toEqual(trees.slice(2).sort());
  expect((await w.using()).from).toBe(folderOf(pstackHome(w.storeFile), trees[3] ?? ""));
});
