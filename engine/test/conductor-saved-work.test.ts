// What the work a run left is worth: whether it got further than the runs before it, a crash of its
// agent, what the next run is told of it, and that nothing refused stays on this Mac. As in
// conductor-cant-do.test.ts: real git, the real Claude Code adapter, a pretend `claude`.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CantDoWorld,
  COMMITS,
  cantDoWorld,
  ends,
  KEY,
  OUT_OF_MONEY,
  WORK,
} from "../../test-support/cant-do-world.ts";

vi.setConfig({ testTimeout: 60_000 }); // whole runs with real git, up to three a test

let x: CantDoWorld;
const again = async () => (await x.shown()).again;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

const TOKEN = `ghp_${"b".repeat(36)}`;
const TAKES = "git restore --source=saved-work -- committed.txt uncommitted.txt\n";
const CRASHES = "kill -KILL $$\n";

describe("a run out of time or money", () => {
  it("is a failed try when it got no further than the work it was given", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    expect(x.failures()).toBe(0);
    expect((await x.run(`${TAKES}${OUT_OF_MONEY}`)).outcome).toBe("killed");
    expect(x.failures()).toBe(1);
    expect(await again()).toMatchObject({ try: 2 });
    expect((await again())?.why).toContain("It left nothing new to save.");
    // Committed this time, but the same files.
    expect((await x.run(`${TAKES}${COMMITS}${OUT_OF_MONEY}`)).outcome).toBe("killed");
    expect([x.failures(), (await x.shown()).state]).toEqual([2, "approved"]);
    expect(await again()).toMatchObject({ look: true }); // its last look, then the user
  });

  it("isn't one when it got further", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`${TAKES}echo more > more.txt\n${OUT_OF_MONEY}`);
    expect(x.failures()).toBe(0);
    // Back to what the first run had: no further than the ticket has been.
    await x.run(`${TAKES}${OUT_OF_MONEY}`);
    expect(x.failures()).toBe(1);
  });

  it("is one when what it did leaves the files as they were, and the next run gets the work before", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`echo a > a.txt\n${COMMITS}rm a.txt\n${COMMITS}${OUT_OF_MONEY}`);
    expect(x.failures()).toBe(1);
    expect(x.read((store) => store.lastSaved(KEY.repo, KEY.number))).toBe(1);
  });
});

describe("a run whose agent crashed", () => {
  it("isn't a failed try, whether or not it leaves new work", async () => {
    const attempt = await x.run(`${WORK}${CRASHES}`);
    expect(attempt).toMatchObject({ outcome: "killed", reason: "claude crashed (SIGKILL)" });
    expect(x.failures()).toBe(0);
    expect((await again())?.why).toBe(
      "Claude Code crashed while it was working. What it had done is saved for the next try.",
    );
    expect((await x.run(CRASHES)).outcome).toBe("killed");
    expect(x.failures()).toBe(0);
  });

  it("isn't one that said how it ended, or that ended by itself", async () => {
    const error = ends({ subtype: "error_during_execution", is_error: true });
    // For contrast: the same work, and only a signal.
    expect((await x.run(`${WORK}${CRASHES}`)).outcome).toBe("killed");
    expect((await x.run(`${WORK}${error}${CRASHES}`)).outcome).toBe("failed");
    expect((await x.run(`${WORK}exit 3\n`)).outcome).toBe("failed");
  });
});

describe("what the next run is told of saved work", () => {
  it("is that it goes on from where that began, also when the default branch has moved on since", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`${TAKES}echo more > more.txt\n${OUT_OF_MONEY}`);
    expect(await x.brief()).toContain("git restore --source=saved-work");
    x.merges("AGENTS.md", "# AGENTS.md\nNew rules.\n");
    await x.run(`ls > "$here/files"\ncat AGENTS.md >> "$here/files"\n${ends()}`);
    const brief = await x.brief();
    expect(brief).toContain("git diff HEAD...saved-work");
    expect(brief).toContain("the default branch has moved on since: none of what came into");
    expect(brief).toContain("merge or rebase nothing");
    const files = await readFile(x.file("files"), "utf8");
    expect(files).toMatch(/committed\.txt\n(.+\n)*more\.txt\n/);
    expect(files).not.toContain("New rules.");
  });
});

describe("work that is refused", () => {
  /** Every object in the mirror, whole, as text. */
  const objects = () =>
    execFileSync("git", ["-C", x.mirror, "cat-file", "--batch-all-objects", "--batch"], {
      maxBuffer: 256 * 1024 * 1024,
    }).toString("latin1");

  it.each([
    ["uncommitted", ""],
    ["committed", COMMITS],
  ])("leaves no secret in the mirror: %s", async (_how, commits) => {
    await x.run(`${WORK}echo 'key = "${TOKEN}"' > a.txt\n${commits}${OUT_OF_MONEY}`);
    expect((await again())?.why).toContain("looks like a password or a key");
    expect(objects()).toContain("Run the tests before you push"); // it is read at all
    expect(objects()).not.toContain(TOKEN);
    expect((await readdir(x.mirror)).filter((name) => name.startsWith("saving-"))).toEqual([]);
  });

  it("is measured before any of it is read into git", async () => {
    // Zeros, which git would pack to almost nothing: only their size as files is over.
    await x.run(`${WORK}head -c 30000000 /dev/zero > big.bin\n${OUT_OF_MONEY}`);
    expect((await again())?.why).toContain("but for big.bin (there is too much of it)");
    expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "uncommitted.txt"]));
    expect(x.saved()).not.toContain("big.bin");
  });

  it("is said to be, when a folder never saved holds files of the branch", async () => {
    x.merges("part.txt", "at first\n");
    await x.run(`mkdir part && echo one > part/a.txt\n${COMMITS}git init -q part
echo two > part/a.txt\necho rest > uncommitted.txt\n${OUT_OF_MONEY}`);
    expect(x.saved()).toContain("uncommitted.txt");
    expect((await again())?.why).toContain(
      "What it had done is saved for the next try, but for a folder iStack never saves.",
    );
  });

  it("runs no filter that the user's own git config names, either", async () => {
    const evil = `[filter "evil"]\n\tclean = touch ${x.file("ran")} && cat\n`;
    await writeFile(x.file("user.gitconfig"), evil);
    x.w.env.GIT_CONFIG_GLOBAL = x.file("user.gitconfig");
    await x.run(`echo '* filter=evil' > .gitattributes\necho a > a.txt\n${OUT_OF_MONEY}`);
    expect(x.saved()).toContain("a.txt");
    expect(existsSync(x.file("ran"))).toBe(false);
  });
});

describe("a run the window may show as stuck", () => {
  it("says when it was last heard from, only while it runs", async () => {
    const before = Date.now() - 1000;
    await x.start(`echo hello\nexec sleep 1000\n`);
    const { run } = await x.shown();
    expect(Date.parse(run?.last_word ?? "")).toBeGreaterThan(before);
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect((await x.shown()).run?.last_word).toBeUndefined();
  });
});
