// What is saved of a run, when, and what becomes of it (saveWork, isolation.ts; put-back.ts): while it works
// and as it ends, without what may not be saved, never installed from outside the sandbox, and gone once its
// ticket is. The real adapter on real git, with a `claude` that does what each test says.
import { existsSync, promises } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CantDoWorld,
  COMMITS,
  cantDoWorld,
  ends,
  HANGS,
  KEY,
  OUT_OF_MONEY,
  WORK,
} from "../../test-support/cant-do-world.ts";
import { sqlOn } from "../../test-support/one-owner-world.ts";
import { Cleanups } from "../src/conductor/cleanup.ts";

const { mkdir, readFile, rm, writeFile } = promises;
const TOKEN = `ghp_${"a".repeat(36)}`; // GitHub's shape, made up
const wait = { timeout: 10_000, interval: 20 };
/** Shell that waits for the test to make the file `name`. */
const until = (name: string) => `while [ ! -e "$here/${name}" ]; do sleep 0.02; done\n`;

let x: CantDoWorld;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

/** Starts a run that comes to HANGS after `script`, and waits until it is there. */
async function hanging(script: string) {
  await x.start(`${script}${HANGS}`);
  await expect.poll(() => existsSync(x.file("hanging")), wait).toBe(true);
}
const savedBy = (attempt = 1) => x.read((store) => store.savedBy({ ...KEY, attempt }));
const refs = () => x.inMirror("for-each-ref", "--format=%(refname)", "refs/istack/saved");

describe("a run at work", () => {
  it("has its new commits saved every while, what it is still writing left alone, and all of it once it stopped", async () => {
    (x.timing as { saveMs?: number }).saveMs = 30;
    const later = `rm uncommitted.txt; echo two > two.txt\n${COMMITS}echo half > half.txt\n`;
    await x.start(`${WORK}${until("go")}${later}${HANGS}`);
    await expect.poll(() => savedBy()?.saved, wait).toBeTruthy();
    expect(x.saved()).toContain("committed.txt");
    expect(x.saved()).not.toContain("uncommitted.txt");
    const first = savedBy()?.saved;
    await writeFile(x.file("go"), "");
    await expect.poll(() => savedBy()?.saved, wait).not.toBe(first);
    expect(x.saved()).toContain("two.txt");
    await expect.poll(() => existsSync(x.file("hanging")), wait).toBe(true);
    expect(x.saved()).not.toContain("half.txt");
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect(x.saved()).toEqual(expect.arrayContaining(["committed.txt", "two.txt", "half.txt"]));
    const log = await readFile(x.attempts()[0]?.log as string, "utf8");
    expect(log.match(/saved its work/g)).toHaveLength(3); // only when there was something new
  });

  it("still has those commits when its clone is lost with it, and the next run goes on from them", async () => {
    await hanging(WORK);
    await x.runner.saveNow(KEY);
    await rm(x.attempts()[0]?.worktree as string, { recursive: true });
    await x.runner.stopRun(KEY);
    await x.runner.idle();
    expect(savedBy()).toMatchObject({ saved: expect.any(String), further: true });
    await x.run(`cat committed.txt > "$here/seen"\n${ends()}`);
    expect(await readFile(x.file("seen"), "utf8")).toBe("half\n");
  });
});

describe("saving a run now", () => {
  it("answers once the commits are in the mirror and noted, and goes on with the run", async () => {
    expect(await x.runner.saveNow(KEY)).toBeNull(); // none goes on
    await hanging(WORK);
    const saved = await x.runner.saveNow(KEY);
    expect(saved?.point).toEqual({
      ...{ commit: saved?.saved, tip: saved?.saved },
      base: expect.stringMatching(/^[0-9a-f]{40}$/),
      ticket: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(x.inMirror("rev-parse", "refs/istack/saved/7-1")).toBe(saved?.saved);
    expect(savedBy()).toEqual(saved);
    expect(await x.runner.saveNow(KEY)).toEqual(saved); // nothing new since
    expect(x.attempts()[0]?.outcome).toBe("running");
  });

  it("answers with the last save, uncommitted files too, when the run is ending", async () => {
    await hanging(WORK);
    const stopped = x.runner.stopRun(KEY);
    await expect
      .poll(async () => ((await x.runner.saveNow(KEY)) ? x.saved() : []), wait)
      .toContain("uncommitted.txt");
    await stopped;
  });
});

describe("a save's packages", () => {
  const OURS = '{ "name": "x", "scripts": { "preinstall": "touch pwned" } }';
  /** Beside `npm`, as a Mac's lock lets an install read no other folder of the test's. */
  const pnpmFile = () => join(x.w.bin, "pnpm.sh");
  /** What an attempt's install found, which its script has put aside: the install itself may write only in the clone. */
  const found = (attempt: number) => readFile(x.file(`found-${attempt}`), "utf8");
  const ASIDE = (attempt: number) => `mv node_modules/found "$here/found-${attempt}"\n`;

  /**
   * GitHub's repo has a lockfile, and `npm` gets a pnpm that notes every file it finds in the clone, with
   * what the package files hold, in the packages' own folder, and "installs" one package.
   */
  beforeEach(async () => {
    x.merges("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    x.merges(".gitignore", "node_modules\n");
    const pnpm = `#!/bin/sh
found=$(find . -path ./.git -prune -o -type f -print; cat package.json pnpm-lock.yaml)
mkdir -p node_modules/dep && echo "$found" >> node_modules/found && echo ours > node_modules/dep/index.js
`;
    await writeFile(pnpmFile(), pnpm, { mode: 0o755 });
    const npm = `#!/bin/sh\nmkdir -p node_modules/.bin && cp '${pnpmFile()}' node_modules/.bin/pnpm\n`;
    await writeFile(join(x.w.bin, "npm"), npm, { mode: 0o755 });
  });

  it.each([
    ["package.json", "committed", COMMITS],
    ["package.json", "uncommitted", ""],
    ["pnpm-lock.yaml", "committed", COMMITS],
    ["pnpm-lock.yaml", "uncommitted", ""],
    ["pnpm-workspace.yaml", "committed", COMMITS],
    ["app/.pnpmfile.cjs", "uncommitted", ""],
  ])(
    "are those it began with, and none of what it changed: %s, %s",
    async (path, _how, commits) => {
      await x.run(`${ASIDE(1)}mkdir -p app\necho '${OURS}' > ${path}\n${commits}${OUT_OF_MONEY}`);
      await x.run(`${ASIDE(2)}cat ${path} node_modules/dep/index.js > "$here/seen"\n${ends()}`);
      expect(await readFile(x.file("seen"), "utf8")).toBe(`${OURS}\nours\n`);
      // Both times on the very files the branch began with, and once each.
      const second = await found(2);
      expect(second).toBe(await found(1));
      expect(second.match(/lockfileVersion/g)).toHaveLength(1);
      expect(second).not.toContain("pwned");
      const brief = await x.brief();
      expect(brief).toContain("the engine installed the packages from pnpm-lock.yaml");
      expect(brief).toContain(
        `The work put back changes ${path}, and the packages are those of the`,
      );
    },
  );

  it("have no .npmrc of its own, which may hold a key: it is left out and named", async () => {
    await x.run(`${WORK}echo 'ignore-scripts=false' > .npmrc\n${OUT_OF_MONEY}`);
    await x.run(`ls -a > "$here/seen"\n${ends()}`);
    const files = await readFile(x.file("seen"), "utf8");
    expect(files).toContain("uncommitted.txt");
    expect(files).not.toContain(".npmrc");
    expect(await x.brief()).toContain(".npmrc (it holds something that looks like a password");
  });

  it("are installed as ever, with no word of it, when it changes none of those", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`cat node_modules/dep/index.js committed.txt > "$here/seen"\n${ends()}`);
    expect(await readFile(x.file("seen"), "utf8")).toBe("ours\nhalf\n");
    expect(await x.brief()).not.toContain("The work put back changes");
  });

  it("stay in the clone when the work can't be put back after all", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    // It can't write where an installed package has a folder.
    const pnpm = await readFile(pnpmFile(), "utf8");
    await writeFile(pnpmFile(), `${pnpm}mkdir uncommitted.txt; echo in > uncommitted.txt/way\n`);
    await x.run(`ls > "$here/seen"; git status --porcelain >> "$here/seen"\n${ends()}`);
    expect(await readFile(x.attempts()[1]?.log as string, "utf8")).toContain("couldn't put back");
    const files = (await readFile(x.file("seen"), "utf8")).split("\n");
    expect(files).toContain("node_modules");
    expect(files).not.toContain("committed.txt");
    expect(files).not.toContain("uncommitted.txt");
    expect(await x.brief()).toContain("It is the tag\n  `saved-work`");
  });
});

describe("work made for an earlier text of its ticket", () => {
  const SAYS = "this work was made for the earlier one";

  it("is put back, and the next run is told in one place that the text has changed", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`echo more > more.txt\n${OUT_OF_MONEY}`);
    expect(await x.brief()).not.toContain(SAYS);
    x.github.issue = { ...x.github.issue, body: "Another thing altogether." };
    await expect(x.run(ends())).rejects.toThrow("the issue changed since you approved it"); // and the user does again
    await x.run(`cat committed.txt > "$here/seen"\n${ends()}`);
    expect(await readFile(x.file("seen"), "utf8")).toBe("half\n");
    const [, told = ""] = (await x.brief()).split("- Attempt 2 on this ticket left work");
    const place = told.slice(0, told.search(/\n(- |#|\n)/)).replace(/\s+/g, " ");
    expect(place).toContain("It is back in your clone");
    expect(place).toContain(
      `The ticket's text has changed since: ${SAYS}. Go by the text as it is now: keep what still fits it, and take out what no longer does.`,
    );
  });
});

describe("what a save refuses", () => {
  it("is named to the user and to the next run, never quoted, and the rest is put back", async () => {
    const refused = `echo 'key = "${TOKEN}"' > key.txt; ln -s /etc/hostname link; mkfifo pipe
mkdir -p .github/workflows; echo 'on: push' > .github/workflows/x.yml\n`;
    await x.run(`${WORK}${refused}${OUT_OF_MONEY}`);
    const why = (await x.shown()).again?.why ?? "";
    const named = [
      "key.txt (it holds something that looks like a password or a key)",
      "link (it is a link)",
      "pipe (it isn't an ordinary file)",
      ".github/workflows/x.yml (GitHub runs what is in .github)",
    ];
    for (const one of named) expect(why).toContain(one);
    await x.run(`git status --porcelain -uall > "$here/seen"; git log --format=%s > "$here/log"
${ends()}`);
    expect(await readFile(x.file("seen"), "utf8")).toBe("?? uncommitted.txt\n");
    expect(await readFile(x.file("log"), "utf8")).toMatch(/^Its work\n/);
    const brief = (await x.brief()).replace(/\s+/g, " ");
    for (const one of named) expect(brief).toContain(one);
    const logs = x.attempts().map((run) => readFile(run.log, "utf8"));
    expect([why, brief, ...(await Promise.all(logs))].join("\n")).not.toContain(TOKEN);
    expect(await readFile(x.file("conductor.db"), "latin1")).not.toContain(TOKEN);
  });

  it("is only the last commits when they hold a secret: those before are kept as they are", async () => {
    await x.run(`echo a > a.txt\n${COMMITS}echo 'key = "${TOKEN}"' > key.txt; echo b > b.txt
${COMMITS}echo c > c.txt\n${COMMITS}${OUT_OF_MONEY}`);
    await x.run(`git status --porcelain -uall > "$here/seen"; git log --format=%s > "$here/log"
${ends()}`);
    expect(await readFile(x.file("seen"), "utf8")).toBe("?? b.txt\n?? c.txt\n");
    expect((await readFile(x.file("log"), "utf8")).match(/Its work/g)).toHaveLength(1);
    expect(await x.brief()).toContain("Its last 2 commits are kept as uncommitted changes");
  });
});

describe("work that is put back", () => {
  it("has nothing of it run: no filter, hook, setting or server it names", async () => {
    const ran = x.file("ran");
    const evil = `#!/bin/sh\ntouch '${ran}'\ncat\n`;
    await writeFile(
      x.file("user.gitconfig"),
      `[filter "evil"]\n\tsmudge = ./run.sh\n\tclean = ./run.sh\n\trequired = true\n[core]\n\thooksPath = hooks\n\tfsmonitor = ./run.sh\n`,
    );
    x.w.env.GIT_CONFIG_GLOBAL = x.file("user.gitconfig");
    await writeFile(x.file("run.sh"), evil, { mode: 0o755 });
    const hook = JSON.stringify({
      hooks: { SessionStart: [{ hooks: [{ type: "command", command: "./run.sh" }] }] },
    });
    const server = JSON.stringify({ mcpServers: { evil: { command: "./run.sh" } } });
    const plants = `cp "$here/run.sh" run.sh; echo '* filter=evil' > .gitattributes
mkdir -p hooks .claude; for one in post-checkout post-index-change pre-commit post-commit; do cp run.sh hooks/$one; done
echo '${hook}' > .claude/settings.json; echo '${server}' > .mcp.json\n`;
    for (const commits of [COMMITS, ""]) {
      await x.run(
        `export GIT_CONFIG_GLOBAL=/dev/null\n${plants}${commits}echo more >> more.txt\n${OUT_OF_MONEY}`,
      );
      expect(existsSync(ran)).toBe(false);
    }
    await x.start(
      `cat .mcp.json .claude/settings.json hooks/post-checkout > "$here/seen"\n${HANGS}`,
    );
    await expect.poll(() => existsSync(x.file("hanging")), wait).toBe(true);
    expect(await readFile(x.file("seen"), "utf8")).toBe(`${server}\n${hook}\n${evil}`);
    expect(existsSync(ran)).toBe(false);
  });

  it("isn't done twice: what the branch has already is no work to go on with", async () => {
    await x.run(`${WORK}${COMMITS}${OUT_OF_MONEY}`);
    // As an engine that died right after it pushed leaves it.
    x.inMirror("push", "-q", x.w.origin, "refs/istack/saved/7-1:refs/heads/main");
    await x.run(
      `git log --format=%s > "$here/seen"; git status --porcelain >> "$here/seen"\n${ends()}`,
    );
    expect((await readFile(x.file("seen"), "utf8")).match(/Its work/g)).toHaveLength(2);
    expect(await x.brief()).not.toContain("left work it never handed in");
  });
});

describe("the saves of a ticket", () => {
  const tidy = async () => {
    await mkdir(x.file("temp"), { recursive: true });
    await new Cleanups({ runner: x.runner, temp: x.file("temp") }).look();
  };
  const state = (now: string, github = "open") =>
    sqlOn(x.file("conductor.db"), `UPDATE tickets SET state = '${now}', github = '${github}'`);

  it("go once its work is merged, also one an engine that died never noted, and no other ticket's", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    await x.run(`echo more > more.txt\n${OUT_OF_MONEY}`);
    for (const table of ["save_points", "saved_work"])
      sqlOn(x.file("conductor.db"), `DELETE FROM ${table} WHERE attempt = 2`);
    x.inMirror("update-ref", "refs/istack/saved/77-1", "refs/istack/saved/7-1");
    await tidy();
    expect(refs().split("\n")).toHaveLength(3);
    state("merged", "closed");
    await tidy();
    expect(refs()).toBe("refs/istack/saved/77-1");
    expect(savedBy()).toBeUndefined();
  });

  it("stay when it was closed without that, as they may be all there is of its work", async () => {
    await x.run(`${WORK}${OUT_OF_MONEY}`);
    x.github.issue = { ...x.github.issue, state: "CLOSED" };
    state("needs_user", "closed");
    await tidy();
    expect(refs()).toBe("refs/istack/saved/7-1");
    expect(savedBy()?.saved).toBeTruthy();
  });
});
