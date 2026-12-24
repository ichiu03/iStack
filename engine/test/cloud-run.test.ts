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
import type { CloudInputs, CloudRequest, CloudResult } from "../src/conductor/cloud-result.ts";
import {
  cancelRun,
  fetchResult,
  findRun,
  pushWork,
  runState,
  runTitle,
  StartUnknown,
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
const inputs: CloudInputs = {
  request_id: request.request_id,
  public_key: keys.publicKey,
  parcel: "c".repeat(40),
  parcel_key: "c2VhbGVk",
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
  agentSaysUsd: 0.03,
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
    expect(await fetched(github(sealed()))).toEqual({ ...work, costUsd: 1.5 });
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

  it.each([0, 0.03, 1e300, null])(
    "counts for the run's whole limit, whatever the agent says it cost (%s)",
    async (agentSaysUsd) => {
      const result = await fetched(github(sealed({ agentSaysUsd })));
      expect(result).toMatchObject({ costUsd: 1.5, agentSaysUsd });
    },
  );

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
    ["a cost below zero", sealed({ agentSaysUsd: -1 }), "not well formed: agentSaysUsd"],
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
  /** What `gh` fails with: its whole command line, and what it printed. */
  const failed = (args: string[], stderr: string) =>
    Object.assign(new Error(`Command failed: gh ${args.join(" ")}\n${stderr}`), {
      stderr,
      code: 1,
    });
  type Look = object[] | string | { gh: string };
  function answered(args: string[], look: Look): string {
    if (Array.isArray(look)) return JSON.stringify({ workflow_runs: look });
    if (typeof look === "string") return look;
    throw failed(args, look.gh);
  }
  /**
   * A GitHub that answers a start with `start`, and each look at its runs with the next of `looks`
   * (the last one again and again): runs, words, or a failure of gh's.
   */
  function starting(start: Look, ...looks: Look[]) {
    const [asked, looked]: string[][][] = [[], []];
    const next = () => looks[looked.length - 1] ?? looks.at(-1) ?? [];
    const gh: Gh = async (args) => {
      const isStart = args.includes("POST");
      (isStart ? asked : looked).push(args);
      return answered(args, isStart ? start : next());
    };
    return { asked, start: (one = inputs) => startRun(gh, REPO, "main", one, quick) };
  }
  const yes = JSON.stringify({ workflow_run_id: RUN });
  const late = { gh: "gh: Bad Gateway (HTTP 502)" };

  it("is asked for with ids and keys as inputs and nothing else, and known by the id GitHub gives", async () => {
    const { asked, start } = starting(yes, []);
    expect(await start()).toBe(RUN);
    expect(asked).toHaveLength(1);
    const [call] = asked;
    expect(call).toContain(`repos/${REPO}/actions/workflows/cloud-run.yml/dispatches`);
    expect(call).toContain("ref=main");
    const given = call?.filter((arg) => arg.startsWith("inputs["));
    expect(given).toEqual(
      Object.entries(inputs).map(([name, value]) => `inputs[${name}]=${value}`),
    );
    const all = starting(yes, []);
    await all.start({ ...request, ...inputs });
    expect(all.asked.flat().join()).not.toMatch(/typo|istack\/7|claude-sonnet/);
    await expect(start({ ...inputs, parcel: "Fix the typo." })).rejects.toThrow("not well formed");
  });

  it("is started once for a request, asked again later or at the same time", async () => {
    const later = starting(yes, [ours(3)]);
    expect(await later.start()).toBe(3);
    expect(later.asked).toHaveLength(0);
    const twice = starting(yes, []);
    expect(await Promise.all([twice.start(), twice.start()])).toEqual([RUN, RUN]);
    expect(twice.asked).toHaveLength(1);
  });

  it("is told from others by its request's id, whichever is listed first", async () => {
    const { start } = starting(late, [], [theirs(2)], [theirs(4), ours(3), theirs(2)]);
    expect(await start()).toBe(3);
  });

  it("is found though GitHub answers the start, or a look for it, with an error", async () => {
    expect(await starting(late, late, [], late, [theirs(2)], [ours(3)]).start()).toBe(3);
  });

  it.each([
    ["GitHub's answer is lost", starting(late, []), "GitHub couldn't be reached"],
    ["GitHub's answer has no id", starting("{}", []), "not well formed: workflow_run_id"],
    ["it can't be looked for after", starting(late, [], late), "GitHub couldn't be reached"],
  ])("isn't said not to have started when that isn't known (%s)", async (_name, { start }, why) => {
    const error: Error = await start().then(String, (thrown) => thrown);
    expect(error).toBeInstanceOf(StartUnknown);
    expect(error.message).toContain("it isn't known whether GitHub started a run for this: ");
    expect(error.message).toContain(why);
  });

  it("isn't asked for while GitHub can't say whether there is one", async () => {
    const { asked, start } = starting(yes, late);
    await expect(start()).rejects.toBeInstanceOf(StartUnknown);
    expect(asked).toHaveLength(0);
  });

  it("is said not to have started when GitHub refuses it", async () => {
    const { start } = starting({ gh: "gh: Resource not accessible (HTTP 403)" }, []);
    await expect(start()).rejects.toThrow("GitHub started no run: this login may not do it");
  });

  it("fails in a few words of ours, never gh's own, which hold the brief and the key", async () => {
    // Words a reason is known by, in the brief: they mustn't be taken for GitHub's.
    const brief = `Fix the rate limit conflict. HTTP 403. ${"x".repeat(30_000)}`;
    const all = { ...request, ...inputs, brief };
    for (const start of [late, { gh: "" }, "<html><h1>Unicorn!</h1></html>", '{"message":"x"}']) {
      const { start: go } = starting(start, []);
      const error: Error = await go(all).then(String, (thrown) => thrown);
      expect(error).toBeInstanceOf(StartUnknown);
      expect(error.message.length).toBeLessThan(200);
      expect(error.message).not.toMatch(/Command failed|gh api|rate limit|xxx|c2VhbGVk|Unicorn/);
    }
  });

  it.each([
    ["HTML", "<html></html>", "it isn't JSON"],
    ["no runs", '{"message":"Not Found"}', "not well formed: workflow_runs"],
    ["a run with no title", '{"workflow_runs":[{"id":4}]}', "not well formed: display_title"],
    ["null", "null", "not well formed: workflow_runs"],
  ])("isn't read from an answer of another shape (%s)", async (_name, answer, why) => {
    await expect(findRun(async () => answer, REPO, request.request_id)).rejects.toThrow(why);
    const state = async () => '{"path":7,"status":"queued"}';
    await expect(runState(state, REPO, RUN)).rejects.toThrow("not well formed: path");
  });

  it("is only one a dispatch started, and the oldest of two of one name", async () => {
    const all = [
      { ...ours(9), event: "workflow_dispatch" },
      { ...ours(5), event: "workflow_dispatch" },
      { ...ours(2), event: "pull_request" }, // anyone's, given our title
    ];
    const gh: Gh = async ([, url = ""]) => {
      const event = new URL(url, "https://api.github.com").searchParams.get("event");
      const listed = all.filter((run) => !event || run.event === event);
      return JSON.stringify({ workflow_runs: listed });
    };
    expect(await findRun(gh, REPO, request.request_id)).toBe(5);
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
    await expect(cancelRun(running, REPO, RUN)).rejects.toThrow("GitHub couldn't be reached");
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
    "are pushed with no mention in their messages, which would message someone",
    async () => {
      const { machine, origin } = run;
      await commitFiles(machine, [["a.md", "one\n"]]);
      const says = "Thank @octocat\n\nFor `@octo-org/core`, from a@example.com";
      gitIn(machine, "commit", "-q", "--amend", "-m", says);
      const result = await made({ "b.md": "two\n" });
      const tip = await push(result);
      expect(gitIn(origin, "rev-parse", BRANCH)).toBe(tip);
      expect(gitIn(origin, "log", "-2", "--format=%B", BRANCH)).toBe(
        "Change b.md\n\nThank @\u200boctocat\n\nFor `@\u200bocto-org/core`, from a@example.com",
      );
      // All else is as it was made: the work, its authors and dates, and what it stands on.
      const facts = ["log", "-2", "--format=%T %an %ae %ad %cn %cd"];
      expect(gitIn(origin, ...facts, BRANCH)).toBe(gitIn(machine, ...facts, result.tip));
      expect(gitIn(origin, "rev-parse", `${BRANCH}~2`)).toBe(run.clone.base);
    },
    GIT_HEAVY,
  );

  it(
    "keep every other byte of a message that isn't UTF-8, and no signature of what it was",
    async () => {
      const { machine, origin } = run;
      await commitFiles(machine, [["a.md", "one\n"]]);
      const lines = gitIn(machine, "cat-file", "commit", "HEAD").split("\n");
      const head = lines
        .filter((line) => /^(?:tree|parent|author|committer) /.test(line))
        .join("\n");
      const old = `${head}\nencoding ISO-8859-1\ngpgsig -----BEGIN\n a\n -----END\n\ncaf\xe9 @a\n`;
      const write = ["-C", machine, "hash-object", "-t", "commit", "-w", "--stdin"];
      const input = Buffer.from(old, "latin1");
      const tip = execFileSync("git", write, { input, encoding: "utf8" }).trim();
      gitIn(machine, "reset", "-q", "--hard", tip);
      const pushed = await push(await made({ "b.md": "two\n" }));
      const raw = execFileSync("git", ["-C", origin, "cat-file", "commit", `${pushed}~1`]);
      expect(raw.toString("latin1")).toBe(
        `${head}\nencoding ISO-8859-1\n\ncaf\xe9 @\xe2\x80\x8ba\n`,
      );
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
