// A cloud run's engine side (engine/src/conductor/cloud-run.ts) against a GitHub that answers its
// API calls from here, and real git: what is refused of what a run hands back and why, and that
// its commits go through the same scan and push as a local run's.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { commitFiles, gitIn, type RunClone, runClone } from "../../test-support/run-clone.ts";
import type { CloudRequest, CloudResult } from "../src/conductor/cloud-result.ts";
import {
  cancelRun,
  fetchResult,
  pushWork,
  runState,
  runTitle,
  startRun,
} from "../src/conductor/cloud-run.ts";
import { newKeys, seal } from "../src/conductor/cloud-seal.ts";
import { serial } from "../src/conductor/isolation.ts";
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
  model: "claude-sonnet-4-5",
  effort: "low",
  usd: "1.5",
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

  it("is never another attempt's", async () => {
    const again = { run: { run_attempt: 2 } };
    await expect(fetched(github(sealed(), again))).rejects.toThrow("left no result");
  });

  it("can't say it cost more than the run was allowed", async () => {
    expect((await fetched(github(sealed({ costUsd: 1e300 })))).costUsd).toBe(1.5);
    expect((await fetched(github(sealed({ costUsd: null })))).costUsd).toBeNull();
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
  const quick = { tries: 4, everyMs: 1 };
  const ours = (id: number) => ({ id, display_title: runTitle(request.request_id) });
  const theirs = (id: number) => ({ id, display_title: runTitle(randomUUID()) });
  /** A GitHub that answers the start with `start`, then each look at its runs with one of `looks`. */
  function starting(start: string | Error, ...looks: (object[] | Error)[]) {
    const calls: string[][] = [];
    const gh: Gh = async (args) => {
      calls.push(args);
      const n = calls.length - 2;
      const answer = n < 0 ? start : looks[Math.min(n, looks.length - 1)];
      if (answer instanceof Error) throw answer;
      return typeof answer === "string" ? answer : JSON.stringify({ workflow_runs: answer });
    };
    return { calls, start: (asked = request) => startRun(gh, REPO, "main", asked, quick) };
  }

  it("is asked for with the request as inputs, and known by the id GitHub gives", async () => {
    const { calls, start } = starting(JSON.stringify({ workflow_run_id: RUN }));
    expect(await start()).toBe(RUN);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call).toContain(`repos/${REPO}/actions/workflows/cloud-run.yml/dispatches`);
    expect(call).toContain("ref=main");
    expect(call).toContain("inputs[brief]=Fix the typo.");
    expect(call).toContain("inputs[usd]=1.5");
    expect(call).toContain(`inputs[public_key]=${keys.publicKey}`);
    const long = { ...request, brief: "x".repeat(66_000) };
    await expect(start(long)).rejects.toThrow("the brief is too long");
  });

  it("is told from others by its request's id, whichever is listed first", async () => {
    const { start } = starting("", [theirs(2)], [theirs(4), ours(3), theirs(2)]);
    expect(await start()).toBe(3);
  });

  it("is found though GitHub answers the start, or a look for it, with an error", async () => {
    const bad = new Error("HTTP 502");
    expect(await starting(bad, bad, [theirs(2)], [ours(3)]).start()).toBe(3);
  });

  it("is said not to have started only once it isn't found, with why", async () => {
    await expect(starting(new Error("HTTP 403"), [theirs(2)]).start()).rejects.toThrow(
      "GitHub started no run: HTTP 403",
    );
    await expect(starting("", []).start()).rejects.toThrow("it lists none for this request");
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

  it("is stopped by the cancel that still lets it upload its work", async () => {
    const calls: string[][] = [];
    const running = github(null, { run: { status: "in_progress" } });
    await cancelRun(
      async (args) => {
        calls.push(args);
        return args.includes("POST") ? "" : running(args);
      },
      REPO,
      RUN,
    );
    const post = calls.find((args) => args.includes("POST"));
    expect(post).toContain(`repos/${REPO}/actions/runs/${RUN}/cancel`);
  });
});

/** A pack of one small file and a delta on it that repeats it until it comes to `size` bytes. */
function bomb(size: number): Buffer {
  const base = Buffer.alloc(0xffffff, 0);
  const number = (value: number): number[] =>
    value < 128 ? [value] : [(value & 127) | 128, ...number(Math.floor(value / 128))];
  /** An object's header: its type and size. */
  const head = (type: number, length: number) =>
    Buffer.from(
      length < 16
        ? [(type << 4) | length]
        : [(type << 4) | (length & 15) | 128, ...number(Math.floor(length / 16))],
    );
  const copy = [0b11110000, 0xff, 0xff, 0xff]; // the whole of it, from its start
  const times = Math.floor(size / base.length);
  const delta = Buffer.from([
    ...number(base.length),
    ...number(times * base.length),
    ...Array.from({ length: times }, () => copy).flat(),
  ]);
  const name = createHash("sha1").update(`blob ${base.length}\0`).update(base).digest();
  const start = Buffer.from("PACK\0\0\0\u0002\0\0\0\u0002", "latin1");
  const body = Buffer.concat([
    ...[start, head(3, base.length), deflateSync(base)],
    ...[head(7, delta.length), name, deflateSync(delta)],
  ]);
  return Buffer.concat([body, createHash("sha1").update(body).digest()]);
}

describe("a run's commits", () => {
  let run: RunClone;
  beforeEach(async () => {
    run = await runClone(REPO, BRANCH);
  }, GIT_HEAVY);
  afterEach(() => run.close());

  /** What a run hands back after committing `files` on the machine, one commit each. */
  async function made(files: Record<string, string>): Promise<CloudResult> {
    const { machine, clone } = run;
    const tip = await commitFiles(machine, Object.entries(files));
    return { ...work, base: clone.base, tip, pack: packed(`${tip}\n^${clone.base}\n`, "--revs") };
  }
  /** The pack of what `names` name on the machine, in base64. */
  const packed = (names: string, ...options: string[]) => {
    const args = ["pack-objects", ...options, "--stdout", "-q"];
    return execFileSync("git", args, { cwd: run.machine, input: names }).toString("base64");
  };
  const push = (result: CloudResult) => pushWork(run.clone, run.attempt, result, process.env);
  /** Built here, never written whole in the repo. */
  const token = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;

  it(
    "are pushed by the engine to the attempt's branch, and nothing else moves",
    async () => {
      const result = await made({ "a.md": "one\n", "b.md": "two\n" });
      expect(await push(result)).toBe(result.tip);
      expect(run.refs()).toEqual([`refs/heads/${BRANCH}`, "refs/heads/main"]);
      expect(gitIn(run.origin, "rev-parse", BRANCH)).toBe(result.tip);
      expect(gitIn(run.origin, "show", `${BRANCH}:b.md`)).toBe("two");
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
      expect(run.refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );

  it(
    "aren't pushed when the agent asked for no PR, or some of its work is missing",
    async () => {
      const result = await made({ "a.md": "one\n" });
      expect(await push({ ...result, title: null, body: null })).toBeNull();
      const problem = "its PR's body couldn't be read: over 65537 bytes";
      await expect(push({ ...result, body: null, problem })).rejects.toThrow(problem);
      await expect(push({ ...result, problem })).rejects.toThrow("so nothing was pushed");
      expect(run.refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );

  it(
    "are refused when they are another ticket's",
    async () => {
      const result = await made({ "a.md": "one\n" });
      const branch = "istack/99/other/1";
      await expect(push({ ...result, branch })).rejects.toThrow(
        `the work is for ${branch}, not ${BRANCH}`,
      );
      expect(run.refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );

  it(
    "are refused before git unpacks them when a few bytes of them come to a huge file",
    async () => {
      const result = await made({ "a.md": "one\n" });
      const pack = bomb(320 * 1024 * 1024);
      expect(pack.length).toBeLessThan(20_000);
      await expect(push({ ...result, pack: pack.toString("base64") })).rejects.toThrow(
        "the run's commits unpack to over 64 MB",
      );
      const left = await readdir(join(run.clone.gitDir, "objects", "pack"));
      expect(left.filter((name) => name.startsWith("pack-cloud"))).toEqual([]);
    },
    GIT_HEAVY,
  );

  it(
    "are refused by git itself when one names a file the pack doesn't hold",
    async () => {
      const result = await made({ "a.md": "one\n" });
      const pack = packed(`${result.tip}\n`);
      await expect(push({ ...result, pack })).rejects.toThrow("git index-pack failed");
    },
    GIT_HEAVY,
  );

  it(
    "wait their turn while the engine uses its copy of the repo",
    async () => {
      const result = await made({ "a.md": "one\n" });
      let free = () => {};
      const busy = new Promise<void>((resolve) => {
        free = resolve;
      });
      const other = serial(run.clone.mirror, () => busy);
      const pushed = push(result);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      expect(run.refs()).toEqual(["refs/heads/main"]);
      free();
      await other;
      expect(await pushed).toBe(result.tip);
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
      expect(run.refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );

  it(
    "are refused when the pack is broken, lacks what they need, or the work starts elsewhere",
    async () => {
      const result = await made({ "a.md": "one\n" });
      const half = Buffer.from(result.pack, "base64").subarray(0, -30).toString("base64");
      await expect(push({ ...result, pack: half })).rejects.toThrow(
        "aren't in a pack git can read",
      );
      await expect(push({ ...result, pack: "" })).rejects.toThrow("commits it doesn't hold");
      await expect(push({ ...result, base: BASE })).rejects.toThrow("not the clone's");
      await expect(push({ ...result, tip: BASE })).rejects.toThrow(
        /^git (update-ref|fetch) failed/,
      );
      expect(run.refs()).toEqual(["refs/heads/main"]);
    },
    GIT_HEAVY,
  );
});
