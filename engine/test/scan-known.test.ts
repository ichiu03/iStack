// What a file held before a run is on GitHub already, so it doesn't stop the run (scanObjects in
// engine/src/conductor/isolation.ts), wherever the run started; anything else that looks like a secret does.
// Real git: a local bare repo is GitHub, and no agent runs.
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { VALUES } from "../../test-support/npm-values.ts";
import {
  commitFiles,
  gitIn,
  mergedSince,
  type RunClone,
  runClone,
} from "../../test-support/run-clone.ts";
import { undoWorld } from "../../test-support/undo-world.ts";
import type { Attempt } from "../src/api.ts";
import { bringBase } from "../src/conductor/clash-run.ts";
import {
  bringSaved,
  type Clone,
  checkIncoming,
  harvest,
  isolatedClone,
  pushIncoming,
  savedRef,
  saveWork,
} from "../src/conductor/isolation.ts";
import { cantGoOn, putBack } from "../src/conductor/put-back.ts";
import { makeUndo } from "../src/conductor/undo-git.ts";
import type { SavePoint } from "../src/conductor/worker.ts";
import { apart, NAMED } from "../src/private-names.ts";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 }); // real git, many times over

const { env } = process;
/** What the scan takes for a token: built here, never written whole in the repo. */
const token = (value: string) => `${"_auth"}Token=${value}`;
const [OLD, SECOND] = [token("example"), token("another-one")];
const GITHUB = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;
const [FILE, OTHER] = ["docs/notes.md", "docs/other.md"];
const REST = Array.from({ length: 12 }, (_, i) => `line ${i}\n`).join("");
/** The file on the default branch, long before any run. */
const HELD = `Set \`${OLD}\` first.\n${REST}`;
const BRANCH = "istack/7/claude-code/1";
const PR = 107;

let x: RunClone;
let run: { attempt: Attempt; clone: Clone };
afterEach(() => x.close());

const places = () => {
  const [mirrorsDir = "", workDir = ""] = ["mirrors", "work"].map((name) => join(x.dir, name));
  return { mirrorsDir, workDir, remote: () => x.origin };
};
const onGithub = (ref: string) => gitIn(x.origin, "rev-parse", ref);
const isPushed = () => x.refs().includes(`refs/heads/${run.attempt.branch}`);
const git = (...args: string[]) => gitIn(run.clone.dir, ...args);
const now = () => `${git("show", `HEAD:${FILE}`)}\n`;
const commit = (...files: [string, string | null][]) => commitFiles(run.clone.dir, files);

/** A run's own clone, made as the engine makes it. */
async function startRun(own: Partial<Attempt> = {}, at?: string | SavePoint) {
  const n = own.attempt ?? 2;
  const log = join(x.dir, "runs", `issue-7-${n}.log`);
  const its = { attempt: n, branch: `istack/7/claude-code/${n}`, session: randomUUID(), ...own };
  const attempt = {
    ...{ ...x.attempt, ...its, log },
    worktree: join(x.dir, "work", `run-${n}`),
  } as Attempt;
  run = { attempt, clone: await isolatedClone(places(), attempt, env, at) };
}
/** Saves the run's work, and starts the next one, which goes on from it. */
async function goOn(own: Partial<Attempt> = {}) {
  const from = run.attempt;
  const saved = await saveWork(run.clone, from, env);
  expect(saved).toMatchObject({ lost: null });
  expect(saved).not.toHaveProperty("left");
  await goOnFrom(saved?.point as SavePoint, from, own);
}
async function goOnFrom(point: SavePoint, from: Attempt, own: Partial<Attempt> = {}) {
  expect(await cantGoOn(places(), from, point, env)).toBeNull();
  await startRun({ attempt: from.attempt + 1, ...own }, point);
  expect(run.clone.base).toBe(point.base);
  await bringSaved(run.clone, from, env);
  await putBack(run.clone, point, env, async () => "HEAD");
}
/** A pull request on GitHub whose copy of the file holds one more such text, and the run that fixes it. */
async function startFix() {
  gitIn(x.machine, "switch", "-qc", BRANCH);
  await commitFiles(x.machine, [[FILE, `${HELD}Its own: ${token("of-the-pr")}\n`]]);
  gitIn(x.machine, "push", "-q", "origin", BRANCH);
  gitIn(x.machine, "switch", "-q", "main");
  await startRun({ branch: BRANCH, fix_pr: PR });
}

/** Every way a run can start, each with the file holding such text at its start. */
const STARTS: Record<string, () => Promise<void>> = {
  "an ordinary run": () => startRun(),
  "a run on another machine, whose start others' work has come after": async () => {
    const start = onGithub("main");
    await mergedSince(x, [[FILE, "gone\n"]]);
    await startRun({}, start);
  },
  "a run that goes on from saved work": async () => {
    await startRun();
    await commit([FILE, `${HELD}Saved, committed.\n`]);
    await writeFile(join(run.clone.dir, FILE), `${HELD}Saved, committed.\nSaved, not committed.\n`);
    await mergedSince(x, [[FILE, "gone\n"]]);
    await goOn();
    expect(git("diff")).toContain("+Saved, not committed.");
    git("commit", "-qam", "The rest");
  },
  "a fix run": startFix,
  "a fix run that goes on from saved work": async () => {
    await startFix();
    await writeFile(join(run.clone.dir, FILE), `${now()}Saved.\n`);
    await goOn({ branch: BRANCH, fix_pr: PR });
    git("commit", "-qam", "The rest");
  },
  "a fix run that merges its base": async () => {
    await startFix();
    const newest = await mergedSince(x, [[FILE, `Theirs: ${token("of-main")}\n${HELD}`]]);
    await bringBase(run.clone, newest, env);
    await commit([FILE, now().replace("line 6\n", "line six\n")]);
    git("merge", "-q", "--no-ff", "-m", "Merge the newest base", newest);
    for (const its of ["of-the-pr", "of-main", "line six"]) expect(now()).toContain(its);
  },
};

/** The engine's own checks and push of what the run committed. */
async function handIn() {
  const tip = await harvest(run.clone, run.attempt, env);
  await checkIncoming(run.clone, tip, env);
  await pushIncoming(run.clone, run.attempt, tip, env);
  return tip;
}
const why = (error: Error) => error.message;
/** Why it is refused, once it is sure that nothing reached GitHub and the reason holds no secret. */
async function refusal(): Promise<string> {
  const before = [...x.refs(), ...x.refs().map(onGithub)];
  const said = await handIn().then(() => "pushed", why);
  expect([...x.refs(), ...x.refs().map(onGithub)]).toEqual(before);
  for (const secret of [OLD, SECOND, GITHUB]) {
    expect(said).not.toContain(secret);
    expect(said).not.toContain(secret.split("=").at(-1));
  }
  return said;
}
const HOLDS = "its commits hold what looks like a secret:";
const NPM = `${HOLDS} an npm auth token in`;

describe.each(Object.entries(STARTS))("%s", (_name, start) => {
  /** The world, with the file on GitHub, and the run at its start. */
  const begin = async () => {
    x = await runClone("owner/repo", BRANCH);
    await mergedSince(x, [[FILE, HELD]]);
    await start();
  };

  it("is pushed when it changes a file that already held what looks like a secret", async () => {
    await begin();
    await commit([FILE, `Before it.\n${now()}After it.\n`]);
    const tip = await handIn();
    expect(onGithub(run.attempt.branch)).toBe(tip);
  });

  it("is refused for one that is new in that file, for a second of its kind, and for a copy of it", async () => {
    await begin();
    const from = git("rev-parse", "HEAD");
    const refused = async (...files: [string, string | null][]) => {
      git("reset", "-q", "--hard", from);
      await commit(...files);
      return refusal();
    };
    const text = now();
    expect(await refused([FILE, `${text}${GITHUB}\n`])).toBe(`${HOLDS} a GitHub token in ${FILE}`);
    expect(await refused([FILE, `${text}${SECOND}\n`])).toBe(`${NPM} ${FILE}`);
    expect(await refused([FILE, text.replace(OLD, SECOND)])).toBe(`${NPM} ${FILE}`);
    expect(await refused([OTHER, `${OLD}\n`])).toBe(`${NPM} ${OTHER}`);
    expect(await refused([OTHER, `${text}A copy.\n`])).toBe(`${NPM} ${OTHER}`);
  });

  it("is refused for one it added and took out again", async () => {
    await begin();
    const text = now();
    await commit([FILE, `${text}${SECOND}\n`], [FILE, `${text}None.\n`]);
    expect(await refusal()).toBe(`${NPM} ${FILE}`);
  });
});

describe("a run", () => {
  const begin = async () => {
    x = await runClone("owner/repo", BRANCH);
    await mergedSince(x, [[FILE, HELD]]);
    await startRun();
  };

  it("may move the file, but not leave it where it was too", async () => {
    await begin();
    git("mv", FILE, OTHER);
    git("commit", "-qm", "Move it");
    await expect(handIn()).resolves.toEqual(expect.any(String));
    await startRun({ attempt: 3 });
    git("mv", FILE, OTHER);
    await commit([OTHER, `${HELD}Moved.\n`], [FILE, "Put back.\n"]);
    expect(await refusal()).toBe(`${NPM} ${OTHER}`);
  });

  it("is refused for a value put where an npm auth token had none, and pushed with a line beside it", async () => {
    await begin();
    const held = VALUES.map(([, was]) => `${was}\n\nmore\n`).join("");
    const from = await mergedSince(x, [[FILE, held]]);
    await startRun({ attempt: 3 });
    expect(run.clone.base).toBe(from);
    for (const [where, was, put] of VALUES) {
      git("reset", "-q", "--hard", from);
      await commit([FILE, held.replace(was, put)]);
      expect([where, await refusal()]).toEqual([where, `${NPM} ${FILE}`]);
      await writeFile(join(run.clone.dir, FILE), held.replace(was, put));
      git("reset", "-q", from);
      const saved = await saveWork(run.clone, run.attempt, env);
      expect([where, saved?.left]).toEqual([where, [{ path: FILE, why: "secret" }]]);
    }
    git("reset", "-q", "--hard", from);
    await commit([FILE, held.replaceAll("\n\nmore", "\n\none more\nmore")]);
    await handIn();
    expect(isPushed()).toBe(true);
  });

  it("may move and change the file in one commit, but not copy it and then take the old one away", async () => {
    await begin();
    await commitFiles(run.clone.dir, [[FILE, null]]);
    git("reset", "-q", "--soft", "HEAD~1");
    await commit([OTHER, `${HELD}Moved.\n`]);
    expect(git("diff", "-M", "--name-status", "HEAD~1", "HEAD")).toMatch(/^R\d+\t/);
    await handIn();
    expect(isPushed()).toBe(true);
    await startRun({ attempt: 3 });
    await commit([OTHER, `${HELD}Copied.\n`], [FILE, null]);
    expect(await refusal()).toBe(`${NPM} ${OTHER}`);
  });

  it("is refused for such text in a message or a name, though a file held it", async () => {
    await begin();
    git("commit", "-q", "--allow-empty", "-m", `Set ${OLD}`);
    expect(await refusal()).toBe(`${NPM} a commit message`);
    git("reset", "-q", "--hard", "HEAD~1");
    await commit([`${OLD}/a.md`, "one\n"]);
    expect(await refusal()).toBe(`${NPM} a file name`);
  });

  it("is refused for a secret in the saved work it goes on from, however that was let through", async () => {
    await begin();
    const { base } = run.clone;
    const tip = await commit([FILE, `${HELD}${SECOND}\n`]);
    const ref = `+${tip}:${savedRef(run.attempt)}`;
    gitIn(run.clone.mirror, "fetch", "-q", run.clone.dir, ref);
    await goOnFrom({ commit: tip, tip, base }, run.attempt);
    await commit([FILE, `${now()}One more line.\n`]);
    expect(await refusal()).toBe(`${NPM} ${FILE}`);
    await commit([FILE, HELD]);
    expect(await refusal()).toBe(`${NPM} ${FILE}`);
  });

  it("starts from no commit that GitHub's branch doesn't have, though the mirror does", async () => {
    await begin();
    const tip = await commit([FILE, `${HELD}${SECOND}\n`]);
    gitIn(run.clone.mirror, "fetch", "-q", run.clone.dir, `+${tip}:${savedRef(run.attempt)}`);
    const later = await commit([FILE, `${HELD}${SECOND}\nmore\n`]);
    gitIn(run.clone.mirror, "fetch", "-q", run.clone.dir, `+${later}:${savedRef(run.attempt)}`);
    await expect(startRun({ attempt: 3 }, tip)).rejects.toThrow();
    for (const own of [{ attempt: 4 }, { attempt: 5, branch: BRANCH, fix_pr: PR }]) {
      if ("fix_pr" in own) gitIn(x.machine, "push", "-q", "origin", `main:${BRANCH}`);
      await startRun(own, { commit: later, tip: later, base: tip });
      expect(run.clone.base).toBe(onGithub("main"));
    }
  });

  it("has a changed file saved with what it held, and left out with anything new", async () => {
    await begin();
    const saved = async (text: string) => {
      await writeFile(join(run.clone.dir, FILE), text);
      return saveWork(run.clone, run.attempt, env);
    };
    const whole = await saved(`${HELD}One more line.\n`);
    expect(whole).toMatchObject({ further: true });
    expect(whole).not.toHaveProperty("left");
    const said = await saved(`${HELD}${SECOND}\n`);
    expect(said?.left).toEqual([{ path: FILE, why: "secret" }]);
  });

  it("may name another repo where the file did, and nowhere else, nor a second one there", async () => {
    const PLAIN = "docs/plain.md";
    x = await runClone("octo/demo", BRANCH);
    await mergedSince(x, [
      [FILE, "As octo/second has it.\n"],
      [PLAIN, "It names none.\n"],
    ]);
    const others = ["octo/second", "octo/third"].map((repo) => ({ repo, on: true }));
    const repos = { own: "octo/demo", others };
    const names = apart(
      async () => "private\n",
      async () => repos,
    );
    await startRun();
    run.clone.apart = () => names("octo/demo");
    await commit([OTHER, "As octo/second has it, too.\n"]);
    expect(await refusal()).toBe(`its commits name ${NAMED} in ${OTHER}`);
    expect(isPushed()).toBe(false);
    git("reset", "-q", "--hard", "HEAD~1");
    await commit([PLAIN, "Now as octo/second has it.\n"]);
    expect(await refusal()).toBe(`its commits name ${NAMED} in ${PLAIN}`);
    git("reset", "-q", "--hard", "HEAD~1");
    await commit([FILE, "As octo/second has it, and octo/third.\n"]);
    expect(await refusal()).toBe(`its commits name ${NAMED} in ${FILE}`);
    git("reset", "-q", "--hard", "HEAD~1");
    await commit([FILE, "As octo/second has it.\nOne more line.\n"]);
    await handIn();
    expect(isPushed()).toBe(true);
  });
});

describe("an undo", () => {
  it("may change a file that holds such text on the default branch, and bring none back", async () => {
    const u = await undoWorld();
    try {
      const { isolation, env } = u.w.runner.deps;
      const undo = (commit: string) =>
        makeUndo({ isolation, env, repo: FAKE_REPO }, { pr: 109, commit });
      u.onMain({ "a.md": HELD, "b.md": `${HELD}${SECOND}\n` });
      const made = await undo(u.merged(9, { "a.md": `${HELD}broken\n` }));
      expect(made).toEqual({ head: expect.stringMatching(/^[0-9a-f]{40}$/) });
      const back = await undo(u.merged(10, { "b.md": `${HELD}broken\n` }));
      expect(back).toEqual({ none: "secret", found: "an npm auth token in b.md" });
    } finally {
      await u.close();
    }
  });
});
