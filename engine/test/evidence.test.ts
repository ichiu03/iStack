// What a run showed: taken once it ended, however it did, with nothing in it trusted, and never a
// reason for a run to fail. The worker here is held until a test ends it, and leaves what prove.ts would.
import { existsSync } from "node:fs";
import { link, mkdir, readdir, rename, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { startsWorld } from "../../test-support/starts-world.ts";
import { ROUTES, type Shown, UNDO_MS } from "../src/api.ts";
import { outbox, prFiles } from "../src/conductor/claude-worker.ts";
import { takeDecisions } from "../src/conductor/decision-log.ts";
import { evidenceDir, SHOWN_LIMITS, showsFix, takenDir } from "../src/conductor/evidence.ts";
import { type Evidence, evidenceIn } from "../src/conductor/evidence-kept.ts";
import { readHanded } from "../src/conductor/isolation.ts";

const LABELS = ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"];
let w: Awaited<ReturnType<typeof startsWorld>>;
let evidence: Evidence;
beforeEach(async () => {
  w = await startsWorld(issue(7, LABELS));
  evidence = evidenceIn(w.file("evidence"));
});
afterEach(() => w.close());

const KEY = { repo: FAKE_REPO, number: 7 };
const COMMIT = "a".repeat(40);
/** A GitHub-shaped token, built here so no scanner flags this file. */
const TOKEN = `gh${"p"}_${"A1b2C3d4E5".repeat(4)}`;
const VIDEO = Buffer.concat([Buffer.from("1a45dfa3", "hex"), Buffer.from("a video")]);
const PICTURE = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("a picture")]);

const proof = (more: Partial<Shown> = {}): Shown => ({
  ...{ v: 1, name: "approve", at: "2026-12-24T08:00:00.000Z", commit: COMMIT, changed: false },
  steps: [{ line: "click card:901", ok: true, answer: "clicked" }],
  ok: true,
  files: [
    { file: "video.webm", kind: "video", says: "all of it" },
    { file: "approved.png", kind: "picture", says: "approved" },
  ],
  ...more,
});

/** Starts #7 and answers where its worker leaves its proofs, that exists. */
async function start(): Promise<string> {
  await w.approve(7);
  w.pass(UNDO_MS);
  await w.poll();
  const log = w.runs.at(-1)?.context.attempt.log;
  expect(log, "a run started").toBeDefined();
  const dir = evidenceDir(String(log));
  await mkdir(dir, { recursive: true });
  return dir;
}

/** Leaves a proof in `dir`, with these files. */
async function leave(dir: string, one: Shown, files: Record<string, Buffer | string> = {}) {
  await mkdir(join(dir, one.name), { recursive: true });
  await writeFile(join(dir, one.name, "proof.json"), JSON.stringify(one));
  for (const [name, bytes] of Object.entries(files))
    await writeFile(join(dir, one.name, name), bytes);
}
const BOTH = { "video.webm": VIDEO, "approved.png": PICTURE };

describe("what a run showed", () => {
  it("is kept beside the store, each file by the proof it is of, and leaves the outbox", async () => {
    const dir = await start();
    await leave(dir, proof(), BOTH);
    expect(await evidence.of(KEY)).toEqual([]); // it is still being made
    await w.end(7);
    expect(w.state(7)).toBe("in_review");
    const kept = await evidence.of(KEY);
    expect(kept).toMatchObject([{ attempt: 1, notes: [], shown: [proof()] }]);
    const run = { ...KEY, attempt: 1 };
    expect(await evidence.file(run, "approve", "video.webm")).toEqual(VIDEO);
    expect(await evidence.file(run, "approve", "approved.png")).toEqual(PICTURE);
    expect(await evidence.file(run, "approve", "proof.json")).toBeNull();
    expect(await evidence.file(run, "approve", "../../../../../settings")).toBeNull();
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(await takenDir(w.attempts(7)[0]?.log ?? ""))).toBe(false);
  });

  it.each(["failed", "stopped"])("is kept of a run that %s", async (how) => {
    await leave(await start(), proof(), BOTH);
    if (how === "failed") await w.end(7, "it broke");
    else await w.post(ROUTES.conductorStop, KEY);
    expect(w.attempts(7)).toMatchObject([{ outcome: how, pr: null }]);
    expect(await evidence.of(KEY)).toMatchObject([{ shown: [{ name: "approve" }] }]);
  });

  it("is nothing at all for a run that left none", async () => {
    await start();
    await w.end(7);
    expect(await evidence.of(KEY)).toEqual([]);
    expect(existsSync(w.file("evidence"))).toBe(false);
  });

  const only = (file: string, kind: Shown["files"][number]["kind"]) =>
    proof({ files: [{ file, kind, says: "" }] });
  it.each<[string, (dir: string) => Promise<unknown>, string]>([
    [
      "is a link to a file elsewhere",
      async (dir) => {
        await leave(dir, only("output.txt", "output"));
        await symlink(w.file("settings"), join(dir, "approve", "output.txt"));
      },
      "approve/output.txt isn't kept: output.txt is a symlink.",
    ],
    [
      "shares its data with a file elsewhere",
      async (dir) => {
        await leave(dir, only("output.txt", "output"), { other: "words" });
        await link(join(dir, "approve", "other"), join(dir, "approve", "output.txt"));
      },
      "approve/output.txt isn't kept: output.txt has other links to it.",
    ],
    [
      "isn't what it says",
      (dir) => leave(dir, only("a.png", "picture"), { "a.png": "<script>" }),
      "approve/a.png isn't kept: it isn't a picture.",
    ],
    [
      "is huge",
      (dir) =>
        leave(dir, only("a.png", "picture"), {
          "a.png": Buffer.concat([PICTURE, Buffer.alloc(SHOWN_LIMITS.picture)]),
        }),
      `approve/a.png isn't kept: a.png is over ${SHOWN_LIMITS.picture} bytes.`,
    ],
    [
      "isn't there",
      (dir) => leave(dir, only("a.png", "picture")),
      "approve/a.png isn't kept: it is empty or gone.",
    ],
  ])("leaves out a file that %s, and says so", async (_, act, note) => {
    await act(await start());
    await w.end(7);
    expect(w.attempts(7)).toMatchObject([{ outcome: "pr", reason: null }]);
    expect(await evidence.of(KEY)).toMatchObject([{ notes: [note], shown: [{ files: [] }] }]);
  });

  it("takes no file by a name that leads elsewhere or of a kind it doesn't know", async () => {
    const files = [
      { file: "../../secret.txt", kind: "output", says: "" },
      { file: "/etc/passwd", kind: "output", says: "" },
      { file: "page.html", kind: "page", says: "" },
      { file: "page.html", kind: "picture", says: "" },
      { file: "a.png", kind: "constructor", says: "" },
    ] as Shown["files"];
    await leave(await start(), proof({ files }), { "page.html": "<script>" });
    await w.end(7);
    expect(await evidence.of(KEY)).toMatchObject([{ notes: [], shown: [{ files: [] }] }]);
  });

  it.each<[string, (dir: string) => Promise<unknown>, string]>([
    [
      "is a link to a folder elsewhere",
      async (dir) => {
        await leave(w.file("mine"), proof(), BOTH);
        await symlink(join(w.file("mine"), "approve"), join(dir, "approve"));
      },
      "approve isn't kept: it isn't a folder.",
    ],
    [
      "was never finished",
      (dir) => mkdir(join(dir, "approve")),
      "approve isn't kept: it was never finished.",
    ],
  ])("takes no proof that %s, and says so", async (_, act, note) => {
    await act(await start());
    await w.end(7);
    expect(w.attempts(7)).toMatchObject([{ outcome: "pr" }]);
    expect(await evidence.of(KEY)).toMatchObject([{ notes: [note], shown: [] }]);
  });

  it("keeps no more of a run than its limit", async () => {
    const dir = await start();
    const big = Buffer.concat([VIDEO, Buffer.alloc(SHOWN_LIMITS.video - VIDEO.length)]);
    const files: Shown["files"] = [{ file: "video.webm", kind: "video", says: "" }];
    for (const name of ["one", "two"])
      await leave(dir, proof({ name, files }), { "video.webm": big });
    await w.end(7);
    const [kept] = await evidence.of(KEY);
    expect(kept?.shown.map((one) => one.files.length)).toEqual([1, 0]);
    expect(kept?.notes).toEqual([
      "two/video.webm isn't kept: the run's evidence is over its limit.",
    ]);
  });

  it("keeps no more than 30 proofs of a run, and says how many it left", async () => {
    const dir = await start();
    for (let i = 10; i < 41; i += 1) await leave(dir, proof({ name: `p${i}`, files: [] }));
    await w.end(7);
    const [kept] = await evidence.of(KEY);
    expect(kept?.shown).toHaveLength(30);
    expect(kept?.notes).toEqual(["It left 31 proofs, of which 30 are kept."]);
  });

  it("holds no secret and names no place on this Mac, in its words or an output", async () => {
    const dir = await start();
    const clone = w.attempts(7)[0]?.worktree ?? "";
    const steps = [
      { line: `run ${clone}/src/a.ts`, ok: true, answer: `see ${os.homedir()}/x\n\u001b[31mred` },
    ];
    const files: Shown["files"] = [
      { file: "output.txt", kind: "output", says: TOKEN },
      { file: "more.txt", kind: "output", says: "" },
    ];
    await leave(dir, proof({ steps, files }), {
      "output.txt": `log in with ${TOKEN}\n`,
      "more.txt": `in ${clone}/src/a.ts\nand ${os.homedir()}/notes\n`,
    });
    await w.end(7);
    const [kept] = await evidence.of(KEY);
    expect(JSON.stringify(kept)).not.toContain(TOKEN);
    expect(kept?.shown[0]?.steps[0]).toEqual({
      ...{ line: "run src/a.ts", ok: true, answer: "see a local file / [31mred" },
    });
    const read = async (file: string) =>
      String(await evidence.file({ ...KEY, attempt: 1 }, "approve", file));
    expect(await read("output.txt")).toMatch(/^\(left out: it holds what looks like /);
    expect(await read("more.txt")).toBe("in src/a.ts\nand a local file");
  });

  it("doesn't take a proof's word that it worked when a step didn't", async () => {
    const steps = [{ line: "see card:901", ok: false, answer: "it isn't there" }];
    await leave(await start(), proof({ steps }), BOTH);
    await w.end(7);
    expect((await evidence.of(KEY))[0]?.shown[0]?.ok).toBe(false);
  });
});

/** A program the run left could put a link in place of any folder the sandbox lets it change. */
describe("a link where the outbox was", () => {
  const mine = () => readdir(w.file("mine"), { recursive: true });
  /** Moves `dir` away and puts a link to a folder of the user's there, that holds what the engine looks for. */
  async function swap(dir: string): Promise<string[]> {
    await leave(w.file("mine/evidence"), proof(), BOTH);
    await leave(w.file("mine"), proof(), BOTH);
    await writeFile(w.file("mine/pr-body.md"), "another ticket's");
    await writeFile(w.file("mine/decisions.tsv"), `${TSV}\n`);
    if (existsSync(dir)) await rename(dir, `${dir}-away`);
    await symlink(w.file("mine"), dir);
    return mine();
  }
  const TSV = "2026-12-24\tbuild\tanother ticket's\twhy\tproof\tdone";

  it("has nothing it leads to moved, deleted, kept or read", async () => {
    const dir = await start();
    const log = w.attempts(7)[0]?.log ?? "";
    const was = await swap(dirname(dir));
    await w.end(7);
    expect(await mine()).toEqual(was);
    expect(await evidence.of(KEY)).toEqual([]);
    expect(await readHanded(log, prFiles(log).body, 1000)).toBeNull();
    expect((await takeDecisions({ log, worktree: "/clone" })).note).toBe("The run left none.");
    expect(existsSync(outbox(log))).toBe(false);
  });

  it("is no way to the user's files as its evidence folder either", async () => {
    const dir = await start();
    const was = await swap(dir);
    await w.end(7);
    expect(await mine()).toEqual(was);
    expect(await evidence.of(KEY)).toEqual([]);
  });

  it("changes nothing once the engine has taken what was there", async () => {
    const dir = await start();
    const log = w.attempts(7)[0]?.log ?? "";
    await writeFile(prFiles(log).body, "its own");
    expect(await readHanded(log, prFiles(log).body, 1000)).toBe("its own");
    await swap(dirname(dir));
    expect(await readHanded(log, prFiles(log).body, 1000)).toBe("its own");
  });
});

describe("kept evidence", () => {
  const save = (number: number, day: string, bytes = PICTURE) =>
    evidence.save(
      { repo: FAKE_REPO, number, attempt: 1 },
      [{ shown: proof(), bytes: new Map([["approved.png", bytes]]) }],
      [],
      new Date(day),
    );
  const left = async () => (await readdir(w.file(`evidence/${FAKE_REPO}`))).sort();

  it("goes when it is old", async () => {
    await save(1, "2026-08-01");
    await save(2, "2026-12-01");
    await evidence.tidy(new Date("2026-12-24"));
    expect(await left()).toEqual(["2"]);
  });

  it("goes when there is no room for it, the oldest first", async () => {
    const small = evidenceIn(w.file("evidence"), { days: 90, bytes: 5000 });
    for (const [number, day] of [
      [1, "2026-12-03"],
      [2, "2026-12-01"],
      [3, "2026-12-02"],
    ] as const)
      await save(number, day, Buffer.alloc(2000));
    await small.tidy(new Date("2026-12-24"));
    expect(await left()).toEqual(["1", "3"]);
  });

  it("goes when its engine stopped halfway through keeping or deleting it", async () => {
    await save(1, "2026-12-01");
    const at = w.file(`evidence/${FAKE_REPO}`);
    const day = new Date("2026-12-23");
    for (const half of ["2/1", "3/1.gone", "4/1.new"]) {
      await mkdir(join(at, half, "approve"), { recursive: true });
      await utimes(join(at, half), day, day);
    }
    await evidence.tidy(new Date("2026-12-24"));
    expect(await left()).toEqual(["1"]);
  });

  it("is there whole when old evidence is deleted as it is kept", async () => {
    const key = { repo: FAKE_REPO, number: 5 };
    const names = ["one", "two", "three"];
    const taken = names.map((name) => ({
      ...{ shown: proof({ name }), bytes: new Map([["approved.png", PICTURE]]) },
    }));
    const now = new Date();
    /** Keeps a run's twice, the second over the first, with old evidence deleted all the while. */
    const saved = async (attempt: number) => {
      let saving = true;
      const save = () => evidence.save({ ...key, attempt }, taken, [], now);
      const done = save()
        .then(save)
        .finally(() => (saving = false));
      while (saving) await evidence.tidy(now);
      await done;
    };
    const attempts = Array.from({ length: 20 }, (_, i) => i + 1);
    for (const one of attempts) await saved(one);
    expect((await evidence.of(key)).map((one) => one.attempt)).toEqual(attempts);
    const files = attempts.flatMap((attempt) => names.map((name) => ({ attempt, name })));
    for (const { attempt, name } of files)
      expect(await evidence.file({ ...key, attempt }, name, "approved.png")).toEqual(PICTURE);
    expect(await readdir(w.file(`evidence/${FAKE_REPO}/5`))).toHaveLength(20);
  });
});

describe("a bug shown, then its fix", () => {
  const line = (text: string, ok = true) => ({ line: text, ok, answer: "" });
  const old = proof({
    ...{ name: "bug-before", ok: false, commit: "b".repeat(40) },
    steps: [line("click a"), line("see b", false)],
  });
  const ran = line("node a.mjs");
  const never = { ...ran, ok: false, unstarted: true as const };
  const now = proof({ name: "bug-after", steps: [line("click a"), line("see b"), line("shot c")] });
  it.each<[string, Shown[], boolean]>([
    ["the same steps fail on the old version and work on the new", [old, now], true],
    ["the bug was never shown", [now], false],
    ["the fix was never shown", [old], false],
    ["other steps work", [old, { ...now, steps: [line("click a"), line("see d")] }], false],
    ["fewer steps work", [old, { ...now, steps: [line("click a")] }], false],
    ["the old version had changes on it", [{ ...old, changed: true }, now], false],
    ["both are of one version", [old, { ...now, commit: old.commit }], false],
    ["the new one isn't committed yet", [old, { ...now, commit: old.commit, changed: true }], true],
    [
      "a first fix failed, and the next one worked",
      [
        { ...old, commit: "c".repeat(40) },
        { ...now, commit: "d".repeat(40) },
      ],
      false,
    ],
    [
      "its program never ran on the old version",
      [
        { ...old, steps: [never] },
        { ...now, steps: [ran] },
      ],
      false,
    ],
  ])("when %s", (_, all, yes) => {
    expect(showsFix(all, ["e".repeat(40), old.commit])).toBe(yes);
  });
});
