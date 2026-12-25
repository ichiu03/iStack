// Which checks a ticket's small pull requests get: CI's own. The rest are for the one big pull request
// they add up to, and for every other: the branch a pull request comes from says so, never its base alone.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type GitHub, postProof } from "../proof-comment.ts";
import { isPieceBranch, isSmallPr, pieceBranch } from "../small-pr.ts";
import { protectedChanges, runGuard, TRIGGER_WORKFLOW } from "../test-guard.ts";

const OWN = "istack/7/claude-code/1";
const PIECE = pieceBranch(7, 1, 2);
/** From one branch into another, and whether that is a small one. */
const PRS: [string, string, boolean][] = [
  [PIECE, OWN, true],
  [PIECE, "main", false],
  [PIECE, "build/pstack", false],
  [OWN, "main", false],
  [OWN, "build/pstack", false],
  ["claude/istack/7/piece/1-2", OWN, false],
  ["claude/some-work", "build/pstack", false],
];

const FOLDER = join(import.meta.dirname, "../../.github/workflows");
/** Those that run on every pull request, but for CI. */
const workflows = await Promise.all(
  (await readdir(FOLDER))
    .filter((name) => name !== "ci.yml")
    .map(async (name) => ({ name, text: await readFile(join(FOLDER, name), "utf8") })),
).then((all) => all.filter(({ text }) => /^ {2}pull_request:/m.test(text)));

/** Each job's condition as GitHub reads it, "true" for none. */
function conditions(text: string): [string, string][] {
  const jobs = text.slice(text.indexOf("\njobs:\n") + 7).split(/^(?= {2}[a-z-]+:$)/m);
  return jobs.flatMap((job) => {
    const name = /^ {2}([a-z-]+):$/m.exec(job)?.[1];
    const [, block, line] = /^ {4}if: (?:>-\n((?: {6}.*\n)+)|(.*)\n)/m.exec(job) ?? [];
    return name ? [[name, (block ?? line ?? "true").replace(/^"|"$/g, "")]] : [];
  });
}

/** Whether a job with this condition runs on a pull request of this repo's from `head` into `base`. */
function runsOn(condition: string, head: string, base: string): boolean {
  const pull_request = { head: { repo: { full_name: "o/r" } } };
  const github = {
    ...{ head_ref: head, base_ref: base, event_name: "pull_request", repository: "o/r" },
    event: { pull_request },
  };
  const said = new Function("github", "startsWith", "contains", `return ${condition}`);
  const within = (text: string, what: string) => text.includes(what);
  return said(github, (text: string, what: string) => text.startsWith(what), within);
}

describe("a small pull request", () => {
  it.each(PRS)("from %s into %s: %s", (head, base, small) => {
    expect(isSmallPr(head, base)).toBe(small);
  });

  it("goes into its own ticket's branch, and never into another small one's", () => {
    expect(isSmallPr(PIECE, "istack/8/claude-code/1")).toBe(false);
    expect(isSmallPr(PIECE, pieceBranch(7, 1, 1))).toBe(false);
    expect(isPieceBranch(PIECE)).toBe(true);
    expect(isPieceBranch(OWN)).toBe(false);
  });

  it("has only CI run on it, while every other one has each workflow run as before", () => {
    const jobs = workflows.flatMap(({ name, text }) =>
      conditions(text).map(([job, condition]) => ({ job: `${name} ${job}`, condition })),
    );
    expect(jobs.map(({ job }) => job)).toEqual(
      expect.arrayContaining(["test-guard-trigger.yml trigger", "new-tests.yml new-tests"]),
    );
    for (const { job, condition } of jobs) {
      for (const [head, base, small] of PRS) {
        expect({ job, head, base, runs: runsOn(condition, head, base) }).toEqual({
          ...{ job, head, base, runs: !small },
        });
      }
    }
  });
});

describe("the guard and the proof comment", () => {
  const SITE = { server: "https://github.com", repo: "o/r" };
  /** GitHub with one open pull request, from the piece's branch into `base`, and a run on it. */
  const github = (base: string, path: string) => {
    const sha = "a".repeat(40);
    const sent: string[] = [];
    const run = { id: 1, event: "pull_request", path, head_sha: sha, run_attempt: 1 };
    const ended = {
      status: "completed",
      conclusion: "success",
      head_repository: { full_name: "o/r" },
    };
    const head = { sha, ref: PIECE, repo: { full_name: "o/r" } };
    const pull = { number: 5, state: "open", head, base: { ref: base }, labels: [] };
    const answers: [RegExp, unknown][] = [
      [/\/actions\/runs\/1$/, { ...run, ...ended }],
      [/\/commits\/\w+\/pulls/, [pull]],
      [/\/jobs\?/, { jobs: [] }],
      [/\/artifacts\?/, { artifacts: [] }],
      [/\/pulls\/5$/, pull],
      [/./, []],
    ];
    const get = (at: string): unknown => answers.find(([path]) => path.test(at))?.[1];
    const api: GitHub = {
      get: async <T>(at: string) => get(at) as T,
      send: async (method, at) => {
        sent.push(`${method} ${at}`);
      },
      download: async () => Buffer.from(""),
    };
    return { api, sent };
  };

  it("leave a small one alone, and judge the same branch's work on its way anywhere else", async () => {
    const guarded = async (base: string) => {
      const { api, sent } = github(base, TRIGGER_WORKFLOW);
      const said = await runGuard(api, SITE, 1, () => "").catch(String);
      return { said, sent };
    };
    const small = await guarded(OWN);
    expect(small.sent).toEqual([]);
    expect(small.said).toContain("Skipped: no open PR");
    for (const base of ["main", "build/pstack"]) {
      expect((await guarded(base)).sent).toContain(`POST /repos/o/r/statuses/${"a".repeat(40)}`);
    }
    const proof = async (base: string) => {
      const { api, sent } = github(base, ".github/workflows/ci.yml");
      await postProof(api, SITE, 1);
      return sent;
    };
    expect(await proof(OWN)).toEqual([]);
    expect(await proof("main")).toEqual(["POST /repos/o/r/issues/5/comments"]);
  });

  it("guard the code that opens, checks and lands small ones", () => {
    const files = ["pieces", "piece-rows", "piece-take", "piece-check"];
    for (const file of files.map((name) => `engine/src/conductor/${name}.ts`)) {
      expect(protectedChanges(`M\0${file}\0`)).toHaveLength(1);
    }
  });
});
