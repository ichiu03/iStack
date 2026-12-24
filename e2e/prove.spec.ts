// Proof in one command (.claude/skills/verify-istack/prove.ts): the real window opened on sample data,
// used and filmed, on this version and on an earlier one, and a command run; each leaving what
// the engine reads (Shown). The engine's side is engine/test/evidence.test.ts.
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron, expect, test } from "@playwright/test";
import { electronFlags } from "../.claude/skills/verify-istack/video.ts";
import type { Shown } from "../engine/src/api.ts";
import { evidenceDir, PROVE, takeShown } from "../engine/src/conductor/evidence.ts";
import { answersDir, Desk, dropDesk } from "../engine/src/conductor/proof-desk.ts";

const ROOT = resolve(import.meta.dirname, "..");
const SKILL = join(ROOT, ".claude/skills/verify-istack");
let dir: string;
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "istack-prove-"));
});

/** Runs the tool of the checkout `root`, its proofs in `dir`; `steps` go in a file it is given. */
function prove(name: string, args: string[], steps?: string, root = ROOT) {
  const file = join(dir, "steps.txt");
  if (steps) writeFileSync(file, steps);
  const ran = spawnSync(
    process.execPath,
    [join(root, PROVE), name, ...args, ...(steps ? [file] : [])],
    { cwd: root, encoding: "utf8", env: { ...process.env, EVIDENCE: join(dir, "out") } },
  );
  const at = join(dir, "out", name);
  const read = (one: string) => readFileSync(join(at, one));
  return { ...ran, at, read, proof: () => JSON.parse(String(read("proof.json"))) as Shown };
}

/** What a player makes of a video: its size, and how long it is. */
async function played(video: Buffer) {
  const app = await electron.launch({
    args: [
      join(SKILL, "video-window.mjs"),
      ...electronFlags(),
      `--user-data-dir=${join(dir, "player")}`,
    ],
  });
  try {
    const page = await app.firstWindow();
    return await page.evaluate(async (data) => {
      const player = document.createElement("video");
      player.src = `data:video/webm;base64,${data}`;
      await new Promise((done, fail) => {
        player.onloadeddata = done;
        player.onerror = () => fail(new Error(player.error?.message));
      });
      // To its end: every picture in it can be shown.
      await new Promise((done) => {
        player.onseeked = done;
        player.currentTime = player.duration;
      });
      return { width: player.videoWidth, height: player.videoHeight, seconds: player.duration };
    }, video.toString("base64"));
  } finally {
    await app.close();
  }
}

test("uses the real window and keeps a video, pictures and what came of each step", async () => {
  const shown = prove(
    "approve",
    [],
    `see card:901
click card:901
click ticket-action:approve
see group:working/card:901
shot approved
`,
  );
  expect(shown.stdout).toContain("It worked.");
  expect(shown.status).toBe(0);
  const proof = shown.proof();
  expect(proof).toMatchObject({ v: 1, name: "approve", ok: true });
  expect(proof.commit).toBe(
    execFileSync("git", ["-C", ROOT, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
  );
  expect(proof.steps.map(({ line, ok }) => [line, ok])).toEqual([
    ["see card:901", true],
    ["click card:901", true],
    ["click ticket-action:approve", true],
    ["see group:working/card:901", true],
    ["shot approved", true],
  ]);
  expect(proof.files.map(({ file, kind }) => [file, kind])).toEqual([
    ["approved.png", "picture"],
    ["video.webm", "video"],
  ]);
  const { width, height, seconds } = await played(shown.read("video.webm"));
  expect(width).toBeGreaterThan(800);
  expect(height).toBeGreaterThan(500);
  // Five steps, each held long enough to read.
  expect(seconds).toBeGreaterThan(3);
});

test("stops at a step that fails, and says which and why", () => {
  const shown = prove("broken", [], "see card:901\nclick card:1\nshot never\n");
  expect(shown.status).toBe(1);
  expect(shown.stdout).toContain("It didn't work.");
  const proof = shown.proof();
  expect(proof.ok).toBe(false);
  expect(proof.steps.map(({ line, ok }) => [line, ok])).toEqual([
    ["see card:901", true],
    ["click card:1", false],
  ]);
  expect(proof.steps[1]?.answer).not.toBe("");
  // The bug, for a bug's ticket: to play, and to look at.
  expect(proof.files.map(({ file, kind }) => [file, kind])).toEqual([
    ["failed.png", "picture"],
    ["video.webm", "video"],
  ]);
});

test("shows the same on an earlier commit, from its own files, and leaves no copy behind", () => {
  const copies = () => readdirSync(tmpdir()).filter((name) => name.startsWith("istack-old-"));
  const before = copies();
  const script = join(dir, "which.mjs");
  writeFileSync(
    script,
    'import { existsSync } from "node:fs";\nprocess.exit(existsSync("later.txt") ? 0 : 1);\n',
  );
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8" }).trim();
  const old = git("rev-parse", "HEAD");
  const shown = prove("bug-before", ["--at", old, "--run", process.execPath, script]);
  expect(shown.status).toBe(1);
  expect(shown.proof()).toMatchObject({ ok: false, commit: old, changed: false });
  expect(String(shown.read("output.txt"))).toContain("(exit 1)");
  expect(copies()).toEqual(before);
  const app = prove("old-app", ["--at", old], "see card:901\n");
  expect(app.stdout).toContain("It worked.");
  expect(app.proof()).toMatchObject({ ok: true, commit: old, changed: false });
});

test("asks the engine to open the app where it can't itself, and keeps what came of it", async () => {
  const log = join(dir, "issue-7-1.log");
  const said: string[] = [];
  const desk = new Desk({
    ...{ log, clone: ROOT, session: "s", env: process.env },
    say: (line) => said.push(line),
  });
  await desk.open();
  try {
    const steps = join(dir, "steps.txt");
    writeFileSync(steps, "see card:901\nshot seen\n");
    const asks = (name: string, ...args: string[]) =>
      promisify(execFile)(process.execPath, [join(SKILL, "prove.ts"), name, ...args, steps], {
        cwd: ROOT,
        env: { ...process.env, EVIDENCE: evidenceDir(log), PROVE_DESK: answersDir(log) },
      });
    const { stdout } = await asks("seen");
    expect(stdout).toContain("It worked.");
    expect(said).toEqual(["opens the app for it: seen"]);
    writeFileSync(steps, "see card:1\n");
    await expect(asks("bug-before", "--at", "HEAD")).rejects.toMatchObject({ code: 1 });
  } finally {
    await desk.close();
    await dropDesk(log);
  }
  // As the engine takes it once the run has ended.
  const { taken, notes } = await takeShown({ log, worktree: ROOT });
  expect(notes).toEqual([]);
  const files = taken.map(({ shown, bytes }) => [shown.name, shown.ok, [...bytes.keys()].sort()]);
  expect(files.sort()).toEqual([
    ["bug-before", false, ["failed.png", "video.webm"]],
    ["seen", true, ["seen.png", "video.webm"]],
  ]);
});

test("runs a command and keeps what it printed and how it ended", () => {
  const says = 'console.log("\\u001b[31mred"); console.error("and a complaint"); process.exit(3)';
  const shown = prove("command", ["--run", process.execPath, "-e", says]);
  expect(shown.status).toBe(1);
  expect(shown.proof()).toMatchObject({ ok: false, steps: [{ ok: false, answer: "exit 3" }] });
  const output = String(shown.read("output.txt"));
  expect(output).toContain("red\nand a complaint\n(exit 3)");
  expect(output).not.toContain("\u001b");
});

test("tells words with a space from as many words, and what never ran from what failed", () => {
  const script = join(dir, "two words.mjs");
  writeFileSync(script, "process.exit(process.argv.length - 2);\n");
  const ran = (name: string, ...words: string[]) =>
    prove(name, ["--run", ...words]).proof().steps[0];
  const node = process.execPath;
  expect(ran("quoted", node, script)).toMatchObject({ line: `${node} "${script}"`, ok: true });
  expect(ran("asked", node, script, "a b")).toEqual({
    ...{ line: `${node} "${script}" "a b"`, ok: false, answer: "exit 1" },
  });
  // As a shell hands it over without the quotes.
  expect(ran("unquoted", node, ...script.split(" "))).toMatchObject({ ok: false, unstarted: true });
  expect(ran("no-program", "no-such-program")).toMatchObject({ ok: false, unstarted: true });
  expect(ran("not-found", "/bin/sh", "-c", "no-such-program")).toMatchObject({ unstarted: true });
});

test.describe("a bug shown by what only the new version has", () => {
  const node = process.execPath;
  /** A clone with this version of the tool and more files that no commit of it has. */
  function cloneWith(files: Record<string, string>) {
    const clone = join(dir, "clone");
    execFileSync("git", ["clone", "--quiet", ROOT, clone], { stdio: "ignore" });
    cpSync(SKILL, join(clone, dirname(PROVE)), { recursive: true });
    symlinkSync(join(ROOT, "node_modules"), join(clone, "node_modules"));
    for (const [file, text] of Object.entries(files)) writeFileSync(join(clone, file), text);
    return clone;
  }
  /** What came of a command on the old version, which must have failed. */
  const onOld = (clone: string, name: string, ...words: string[]) => {
    const shown = prove(name, ["--at", "HEAD", "--run", ...words], undefined, clone);
    expect(shown.status).toBe(1);
    return { ...shown, step: shown.proof().steps[0] };
  };
  const NODE_TEST = `import { test } from "node:test";\ntest("it", () => { throw new Error("the bug"); });\n`;

  test("is no bug shown when it is a new test of Vitest's", () => {
    const file = "engine/test/brand-new.test.ts";
    const clone = cloneWith({
      [file]: `import { it } from "vitest";\nit("shows it", () => { throw new Error("the bug"); });\n`,
    });
    const vitest = [node, "node_modules/vitest/vitest.mjs", "run"];
    const { step, stdout } = onOld(clone, "named", ...vitest, file);
    expect(step).toMatchObject({ ok: false, unstarted: true });
    expect(step?.answer).toBe(`exit 1: the old version has no ${file}`);
    expect(stdout).toContain(`It never ran: the old version has no ${file}`);
    // Named in part, as Vitest lets one do.
    const part = onOld(clone, "in-part", ...vitest, "test/brand-new");
    expect(part.step).toMatchObject({ unstarted: true, answer: "exit 1: it found no tests" });
    // One the old version has does run there, whatever the clone's says by now.
    writeFileSync(join(clone, "ci/test/test-guard.test.ts"), "throw new Error('changed');\n");
    const there = prove(
      "there",
      ["--at", "HEAD", "--run", ...vitest, "ci/test/test-guard.test.ts"],
      undefined,
      clone,
    );
    expect(there.proof()).toMatchObject({ ok: true });
  });

  test("is no bug shown when it is a new test of node's", () => {
    const clone = cloneWith({ "brand-new.test.mjs": NODE_TEST });
    const why = "exit 1: the old version has no brand-new.test.mjs";
    for (const [name, word] of [
      ["short", "brand-new.test.mjs"],
      ["whole", join(realpathSync(clone), "brand-new.test.mjs")],
      ["flag", "--import=./brand-new.test.mjs"],
    ] as const)
      expect(onOld(clone, name, node, "--test", word).step).toMatchObject({ unstarted: true });
    expect(onOld(clone, "why", node, "--test", "brand-new.test.mjs").step?.answer).toBe(why);
    // The same test, kept outside the clone: what fails is the bug.
    const kept = join(dir, "kept.test.mjs");
    writeFileSync(kept, NODE_TEST);
    expect(onOld(clone, "kept", node, "--test", kept).step).toEqual({
      ...{ line: `${node} --test ${kept}`, ok: false, answer: "exit 1" },
    });
  });

  test("is no bug shown when a script asks for a module that is new", () => {
    const clone = cloneWith({ "brand-new.mjs": "export const fixed = true;\n" });
    const script = join(dir, "asks.mjs");
    writeFileSync(
      script,
      `const { fixed } = await import(\`file://\${process.cwd()}/brand-new.mjs\`);\nprocess.exit(fixed ? 0 : 1);\n`,
    );
    const { step } = onOld(clone, "module", node, script);
    expect(step).toMatchObject({ ok: false, unstarted: true });
    expect(step?.answer).toBe("exit 1: a module it needs isn't there");
    expect(prove("after", ["--run", node, script], undefined, clone).proof()).toMatchObject({
      ok: true,
    });
  });
});

test("never writes over a proof, and takes no name that leads elsewhere", () => {
  const run = ["--run", process.execPath, "-e", "0"];
  expect(prove("once", run).status).toBe(0);
  const again = prove("once", run);
  expect(again.status).toBe(1);
  expect(again.stderr).toContain("There is a proof called once already.");
  expect(prove("../once", run).status).toBe(1);
  expect(existsSync(join(dir, "once"))).toBe(false);
});
