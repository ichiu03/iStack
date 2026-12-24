// A cloud run's engine side (engine/src/conductor/cloud-run.ts) against a GitHub that answers its
// API calls from here, and real git: what is refused of what a run hands back and why, and that
// its commits go through the same scan and push as a local run's.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type RunWorld, runWorld } from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { claudeTemp } from "../src/conductor/claude-worker.ts";
import type { CloudRequest, CloudResult } from "../src/conductor/cloud-result.ts";
import {
  cancelRun,
  dispatch,
  fetchResult,
  pushWork,
  runState,
  startRun,
} from "../src/conductor/cloud-run.ts";
import { newKeys, seal } from "../src/conductor/cloud-seal.ts";
import { type Clone, isolatedClone } from "../src/conductor/isolation.ts";
import type { Gh } from "../src/gh.ts";

const REPO = "owner/repo";
const RUN = 501;
const BASE = "a".repeat(40);
const BRANCH = "istack/7/claude-code/1";
const GIT_HEAVY = 30_000; // as in conductor-isolation.test.ts

const keys = newKeys();
const request: CloudRequest = {
  request_id: randomUUID(),
  public_key: keys.publicKey,
  base: BASE,
  branch: BRANCH,
  brief: "Fix the typo.",
};
const started = { id: RUN, request, privateKey: keys.privateKey };
const from = { run: RUN, attempt: 1, request: request.request_id };
const work: CloudResult = {
  finished: true,
  exit: 0,
  problem: null,
  base: BASE,
  branch: BRANCH,
  tip: BASE,
  pack: "",
  title: "Fix the typo",
  body: "Fixed.",
  conversation: "hello",
  costUsd: 0.03,
};
const sealed = (over: object = {}, to = keys.publicKey, by = from) =>
  seal(JSON.stringify({ ...work, ...over }), to, by);

/** A GitHub with run RUN, done, that left `file` (none when null); `run` and `artifact` change it. */
function github(file: string | null, { run = {}, artifact = {} } = {}): Gh {
  const path = ".github/workflows/cloud-run.yml";
  const answers: Record<string, () => string> = {
    [`repos/${REPO}/actions/runs/${RUN}`]: () =>
      JSON.stringify({ path, status: "completed", conclusion: "success", run_attempt: 1, ...run }),
    [`repos/${REPO}/actions/runs/${RUN}/artifacts?per_page=100`]: () => {
      const one = { id: 9, name: "cloud-run-1.sealed", expired: false, size_in_bytes: 1000 };
      return JSON.stringify({ artifacts: file === null ? [] : [{ ...one, ...artifact }] });
    },
    [`repos/${REPO}/actions/artifacts/9/zip`]: () => file ?? "",
  };
  return async ([, url = ""]) => {
    const answer = answers[url];
    if (!answer) throw new Error(`unexpected call: ${url}`);
    return answer();
  };
}

const fetched = (gh: Gh) => fetchResult(gh, REPO, started);

/** A sealed file with one character of the line `line` changed to another of its alphabet. */
function tampered(file: string, line: number): string {
  const lines = file.split("\n");
  const text = lines[line] as string;
  const at = Math.floor(text.length / 3);
  lines[line] = `${text.slice(0, at)}${text[at] === "A" ? "B" : "A"}${text.slice(at + 1)}`;
  return lines.join("\n");
}

describe("what a run hands back", () => {
  it("is opened with the run's own key", async () => {
    expect(await fetched(github(sealed()))).toEqual(work);
  });

  it("is refused when its sealed part was changed", async () => {
    await expect(fetched(github(tampered(sealed(), 2)))).rejects.toThrow(
      "the result was changed after the run sealed it",
    );
  });

  it("is refused when only its readable header was changed to name this run", async () => {
    const other = sealed({}, keys.publicKey, { ...from, run: 502 });
    await expect(fetched(github(other.replace('"run":502', `"run":${RUN}`)))).rejects.toThrow(
      "the result was changed after the run sealed it",
    );
  });

  it("is refused when it is sealed to another key", async () => {
    await expect(fetched(github(sealed({}, newKeys().publicKey)))).rejects.toThrow(
      "the result is sealed to another key than this run's",
    );
  });

  it.each([
    ["run", { run: 502 }, "its run is 502, not 501"],
    ["attempt", { attempt: 2 }, "its attempt is 2, not 1"],
    ["request", { request: "another" }, 'its request is "another"'],
  ])("is refused when it is from another run (%s)", async (_name, by, why) => {
    const file = sealed({}, keys.publicKey, { ...from, ...by });
    await expect(fetched(github(file))).rejects.toThrow(`the result is from another run: ${why}`);
  });

  it("is refused when the run left none, or it is gone from GitHub", async () => {
    const cancelled = { run: { conclusion: "cancelled" } };
    await expect(fetched(github(null, cancelled))).rejects.toThrow(
      "run 501 (cancelled) left no result",
    );
    await expect(fetched(github(sealed(), { artifact: { expired: true } }))).rejects.toThrow(
      "run 501's result has expired on GitHub",
    );
  });

  it("isn't downloaded when it is too big, or while the run still goes", async () => {
    await expect(fetched(github("", { artifact: { size_in_bytes: 1e9 } }))).rejects.toThrow(
      "run 501's result is 1000000000 bytes, over",
    );
    await expect(fetched(github(sealed(), { run: { status: "in_progress" } }))).rejects.toThrow(
      "run 501 is still running",
    );
  });

  it.each([
    ["not a sealed file", "<html>", "the run's result isn't a sealed file"],
    ["not JSON", seal("hi", keys.publicKey, from), "it isn't JSON"],
    ["no tip", sealed({ tip: undefined }), "not well formed: tip"],
    ["a tip that is an option", sealed({ tip: "--upload-pack=x" }), "not well formed: tip"],
    ["a cost below zero", sealed({ costUsd: -1 }), "not well formed: costUsd"],
    ["a pack that isn't base64", sealed({ pack: "!!" }), "not well formed: pack"],
    ["other work's branch", sealed({ branch: "main" }), "for other work: its branch is main"],
    ["other work's base", sealed({ base: "b".repeat(40) }), "for other work: its base is bbb"],
  ])("is refused when it isn't well formed (%s)", async (_name, file, why) => {
    await expect(fetched(github(file))).rejects.toThrow(why);
  });
});

describe("a run on GitHub", () => {
  const runs = (...ids: number[]) => JSON.stringify({ workflow_runs: ids.map((id) => ({ id })) });
  const listing = (...answers: string[]): Gh => {
    let n = 0;
    return async () => answers[Math.min(n++, answers.length - 1)] as string;
  };
  const quick = { tries: 3, everyMs: 1 };
  const asked = async () => null;

  it("is asked for with the request as inputs, and known by the id GitHub gives", async () => {
    let call: string[] = [];
    const gh: Gh = async (args) => {
      call = args;
      return JSON.stringify({ workflow_run_id: RUN });
    };
    expect(await dispatch(gh, REPO, "main", request)).toBe(RUN);
    expect(call).toContain(`repos/${REPO}/actions/workflows/cloud-run.yml/dispatches`);
    expect(call).toContain("ref=main");
    expect(call).toContain("inputs[brief]=Fix the typo.");
    expect(call).toContain(`inputs[public_key]=${keys.publicKey}`);
    const long = { ...request, brief: "x".repeat(66_000) };
    await expect(dispatch(gh, REPO, "main", long)).rejects.toThrow("the brief is too long");
  });

  it("is found as the one new run, and never guessed between two", async () => {
    expect(await startRun(listing(runs(1), runs(1), runs(2, 1)), REPO, asked, quick)).toBe(2);
    await expect(startRun(listing(runs(1), runs(3, 2, 1)), REPO, asked, quick)).rejects.toThrow(
      "can't tell which run is ours: 3, 2",
    );
    await expect(startRun(listing(runs(1)), REPO, asked, quick)).rejects.toThrow(
      "GitHub started no run",
    );
  });

  it("is read only when it is of the cloud workflow", async () => {
    const ci = { run: { path: ".github/workflows/ci.yml" } };
    await expect(runState(github(null, ci), REPO, RUN)).rejects.toThrow("not a cloud run");
    expect(await runState(github(null, { run: { status: "queued" } }), REPO, RUN)).toMatchObject({
      state: "queued",
    });
  });

  it("is left alone by a stop once it is done, and a stop GitHub refuses is not hidden", async () => {
    await cancelRun(github(null), REPO, RUN);
    const running = github(null, { run: { status: "in_progress" } });
    await expect(cancelRun(running, REPO, RUN)).rejects.toThrow("unexpected call");
  });
});

describe("a run's commits", () => {
  let world: RunWorld;
  let attempt: Attempt;
  let clone: Clone;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
  const refs = () => git(world.origin, "for-each-ref", "--format=%(refname)").split("\n");

  beforeEach(async () => {
    world = await runWorld();
    const { dir } = world;
    const [worktree, log] = [join(dir, "work", "run"), join(dir, "runs", "issue-7-1.log")];
    const ours = { repo: REPO, number: 7, attempt: 1, branch: BRANCH };
    attempt = { ...ours, worktree, log, session: randomUUID() } as Attempt;
    const places = { mirrorsDir: join(dir, "mirrors"), workDir: join(dir, "work") };
    const remote = () => world.origin;
    clone = await isolatedClone({ ...places, remote }, attempt, process.env);
  }, GIT_HEAVY);

  afterEach(async () => {
    for (const path of [world.dir, claudeTemp(attempt.session)]) {
      await rm(path, { recursive: true, force: true });
    }
  });

  const me = ["-c", "user.name=test", "-c", "user.email=test@example.com"];
  /** What a run hands back after committing `files` on the machine, one commit each. */
  async function made(files: Record<string, string>): Promise<CloudResult> {
    const machine = world.checkout; // stands in for GitHub's machine
    for (const [name, text] of Object.entries(files)) {
      await writeFile(join(machine, name), text);
      git(machine, "add", name);
      git(machine, ...me, "commit", "-qm", `Add ${name}`);
    }
    const tip = git(machine, "rev-parse", "HEAD");
    const input = `${tip}\n^${clone.base}\n`;
    const revs = ["pack-objects", "--revs", "--stdout", "-q"];
    const pack = execFileSync("git", revs, { cwd: machine, input }).toString("base64");
    return { ...work, base: clone.base, tip, pack };
  }
  const push = (result: CloudResult) => pushWork(clone, attempt, result, process.env);
  /** Built here, never written whole in the repo. */
  const token = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;

  it(
    "are pushed by the engine to the attempt's branch, and nothing else moves",
    async () => {
      const result = await made({ "a.md": "one\n", "b.md": "two\n" });
      expect(await push(result)).toBe(result.tip);
      expect(refs()).toEqual([`refs/heads/${BRANCH}`, "refs/heads/main"]);
      expect(git(world.origin, "rev-parse", BRANCH)).toBe(result.tip);
      expect(git(world.origin, "show", `${BRANCH}:b.md`)).toBe("two");
    },
    GIT_HEAVY,
  );

  it(
    "are refused, with nothing pushed, when a secret is in them or in the PR's words",
    async () => {
      const result = await made({ "notes.md": `${token}\n`, "a.md": "one\n" });
      const why = "its commits hold what looks like a secret: a GitHub token in notes.md";
      await expect(push(result)).rejects.toThrow(why);
      const words = { ...(await made({ "c.md": "three\n" })), body: token };
      await expect(push(words)).rejects.toThrow("its PR's title or body holds");
      expect(refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );

  it(
    "are kept, not pushed, when the run was stopped or failed",
    async () => {
      const result = await made({ "a.md": "one\n" });
      for (const end of [{ finished: false, exit: null }, { exit: 1 }]) {
        await expect(push({ ...result, ...end })).rejects.toThrow("the run didn't end well");
      }
      expect(refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );

  it(
    "are refused when the pack is broken, lacks what they need, or the work starts elsewhere",
    async () => {
      const result = await made({ "a.md": "one\n" });
      const half = Buffer.from(result.pack, "base64").subarray(0, -30).toString("base64");
      await expect(push({ ...result, pack: half })).rejects.toThrow("git index-pack failed");
      await expect(push({ ...result, pack: "" })).rejects.toThrow("commits it doesn't hold");
      await expect(push({ ...result, base: BASE })).rejects.toThrow("not the clone's");
      await expect(push({ ...result, tip: BASE })).rejects.toThrow(
        /^git (update-ref|fetch) failed/,
      );
      expect(refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );
});
