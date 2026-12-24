// A default branch that breaks after iStack merged something, in tests: merge-world's GitHub, which here
// also makes real merge commits in the local bare repo, runs checks on each commit of `main` as the test
// says, judges tests with the guard's own rule, and opens, merges and closes the undo's PR. The engine's
// git is the real one. Anything that asks GitHub for more, such as a label on a PR, throws.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { protectedChanges } from "../ci/test-guard.ts";
import { type Board, ROUTES } from "../engine/src/api.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { Undos } from "../engine/src/conductor/undo.ts";
import type { Gh } from "../engine/src/gh.ts";
import { FAKE_REPO, type FakeIssue, issue } from "./github-fake.ts";
import { MINUTE, mergeWorld, NEEDS_LABEL } from "./merge-world.ts";
import { seedInReview } from "./review-seed.ts";
import { answer, PR, TICKET, type WorldOptions } from "./review-world.ts";

/**
 * What a required check came to on a commit: a job's conclusion, or that it runs, or never started. Or
 * it failed for one of the jobs it gathers, as `check` does in ci.yml: which was cut short, or failed.
 */
export type Check =
  | ("success" | "failure" | "cancelled" | "timed_out" | "running" | "none")
  | ("part cancelled" | "part timed_out" | "part failure");

interface UndoPull {
  number: number;
  branch: string;
  title: string;
  body: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  base: string;
  head: string;
  labelled: boolean;
}

const API = `repos/${FAKE_REPO}/`;
const BY = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
const flag = (args: string[], name: string) => args[args.indexOf(name) + 1] ?? "";

/** The jobs of a run whose required check came to `check`. */
function jobsAt(id: number, check: Check) {
  const part = /^part (\w+)$/.exec(check)?.[1];
  const conclusion = check === "running" ? null : part ? "failure" : check;
  // Not a required check: what it comes to counts only for why a required one failed.
  const other = { status: "completed", conclusion: part ?? "failure" };
  return [
    {
      ...{ id: id + 1, name: "check", status: conclusion ? "completed" : "in_progress" },
      ...{ conclusion, steps: [{ number: 1, name: "Run pnpm test", conclusion }] },
    },
    { id: id + 2, name: "windows (2)", ...other, steps: [{ ...other, name: "Run pnpm e2e" }] },
  ];
}

export async function undoWorld(options: WorldOptions & { answers?: unknown[] } = {}) {
  const m = await mergeWorld(options.answers ?? [answer("ship"), answer("ship")], options);
  const { w } = m;
  const origin = w.github.origin;
  const git = (...args: string[]) => w.github.git(...args);
  const tip = () => git("rev-parse", "refs/heads/main");
  /** Each ref anyone pushed, as the bare repo's own hook saw it: `<ref> <old> <new>`. */
  const pushLog = join(w.dir, "pushes.txt");
  const hook = `#!/bin/sh\nwhile read old new ref; do echo "$ref $old $new" >> '${pushLog}'; done\n`;
  writeFileSync(join(origin, "hooks", "pre-receive"), hook);
  chmodSync(join(origin, "hooks", "pre-receive"), 0o755);

  /** Someone's checkout, whose commits land in the bare repo without a push. */
  const desk = join(w.dir, "desk");
  execFileSync("git", ["clone", "-q", origin, desk]);
  const at = (...args: string[]) =>
    execFileSync("git", ["-C", desk, ...BY, ...args], { encoding: "utf8" }).trim();
  const land = (ref: string) => {
    git("fetch", "-q", desk, `+HEAD:refs/desk/${ref}`);
    git("update-ref", `refs/heads/${ref}`, `refs/desk/${ref}`);
  };
  const change = (files: Record<string, string | null>, title: string) => {
    for (const [name, text] of Object.entries(files)) {
      if (text === null) at("rm", "-q", name);
      else {
        mkdirSync(dirname(join(desk, name)), { recursive: true });
        writeFileSync(join(desk, name), text);
      }
    }
    at("add", "-A");
    at("commit", "-qm", title);
  };
  /** Puts `from` in the default branch as GitHub's merge button does, and answers the commit it made. */
  const merge = (from: string, pr: number) => {
    at("fetch", "-q", "origin", "main");
    at("checkout", "-q", "-B", "main", "origin/main");
    at("fetch", "-q", "origin", from);
    at("merge", "-q", "--no-ff", "-m", `Merge pull request #${pr}`, "FETCH_HEAD");
    land("main");
    return tip();
  };

  const github = {
    /** What the required check came to on each commit of the default branch; `other` for any not named. */
    main: new Map<string, Check>(),
    other: "success" as Check,
    /** What it comes to on an undo's PR. */
    onUndo: "success" as Check,
    required: ["check", "test-guard"],
    pulls: [] as UndoPull[],
    merged: new Map<number, string>(),
    /** The issues of tickets that aren't the world's own. */
    issues: new Map<number, FakeIssue & { body: string }>(),
    /** Runs before, and after, each call has done its work: throws to fail it, or never ends. */
    before: async (_args: string[]): Promise<unknown> => undefined,
    after: async (_args: string[]): Promise<unknown> => undefined,
    calls: [] as string[][],
  };
  m.github.merge = async (head) => {
    if (head !== w.github.head) throw new Error("Head branch was modified. Review and try again.");
    const { title } = w.github.pr;
    git("update-ref", "refs/heads/merging", head);
    const commit = merge("merging", PR);
    w.github.merge(); // its branch goes, and GitHub notes when
    git("update-ref", "refs/heads/main", commit);
    git("update-ref", "-d", "refs/heads/merging");
    w.github.pr.title = title;
    github.merged.set(PR, commit);
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
  };

  const headOf = (pull: UndoPull) => {
    const now = git("for-each-ref", "--format=%(objectname)", `refs/heads/${pull.branch}`);
    if (pull.state === "OPEN" && now) pull.head = now;
    return pull.head;
  };
  const checkOf = (sha: string, event: string) =>
    event === "push" ? (github.main.get(sha) ?? github.other) : github.onUndo;
  const runsOn = (sha: string, event: string) => {
    const check = checkOf(sha, event);
    const done = check !== "running";
    const run = { id: Number.parseInt(sha.slice(0, 7), 16), event, head_sha: sha };
    const status = done ? "completed" : "in_progress";
    const ours = { ...run, path: ".github/workflows/ci.yml", head_branch: "main", status };
    // What else GitHub hangs on the default branch's commits: the guard's run for some other PR.
    const guard = { ...ours, id: 1, path: ".github/workflows/test-guard.yml" };
    const noise = { ...guard, event: "workflow_run", status: "completed" };
    return check === "none" ? [noise] : [noise, ours];
  };
  const jobsOf = (id: number) => {
    if (id === 1)
      return [{ id: 1, name: "test-guard", status: "completed", conclusion: "failure" }];
    const all = [...git("rev-list", "--all").split("\n")];
    const sha = all.find((one) => Number.parseInt(one.slice(0, 7), 16) === id) as string;
    const undo = github.pulls.some((pull) => headOf(pull) === sha);
    const check = checkOf(sha, undo ? "pull_request" : "push");
    return jobsAt(id, check);
  };
  const guardOf = (pull: UndoPull) => {
    const files = git("diff", "--name-status", "-z", "-M", `main...${headOf(pull)}`);
    const passes = pull.labelled || protectedChanges(files).length === 0;
    return passes ? { state: "success", description: "Fine." } : NEEDS_LABEL;
  };
  const view = (pull: UndoPull) => {
    const open = github.onUndo === "success" && guardOf(pull).state === "success";
    return {
      ...{ number: pull.number, state: pull.state, isDraft: false, isCrossRepository: false },
      ...{ baseRefName: pull.base, headRefName: pull.branch, headRefOid: headOf(pull) },
      ...{ mergeable: "MERGEABLE", mergeStateStatus: open ? "CLEAN" : "BLOCKED", labels: [] },
      ...{ mergedAt: null, body: pull.body },
    };
  };
  const pull = (number: string) => {
    const found = github.pulls.find((one) => String(one.number) === number);
    if (!found) throw new Error(`no undo PR ${number}`);
    return found;
  };

  /** GitHub's answers to what the engine reads with `gh api`, by path; nothing is merge-world's. */
  const reads: [RegExp, (...found: string[]) => unknown][] = [
    [
      /^rules\/branches\/main/,
      () => {
        const required_status_checks = github.required.map((context) => ({ context }));
        const parameters = { required_status_checks };
        return [{ type: "deletion" }, { type: "required_status_checks", parameters }];
      },
    ],
    [
      /^actions\/runs\?head_sha=([0-9a-f]{40})&event=(\w+)/,
      (sha = "", event = "") => {
        const known = event === "push" || github.pulls.some((one) => headOf(one) === sha);
        return known ? { workflow_runs: runsOn(sha, event) } : undefined;
      },
    ],
    [/^actions\/runs\/(?!900\/)(\d+)\/jobs/, (run) => ({ jobs: jobsOf(Number(run)) })],
    [
      /^actions\/jobs\/\d+\/logs$/,
      () => "##[group]Run pnpm test\n##[endgroup]\nexpected 1 page, got 2\n##[error]exit code 1\n",
    ],
    [
      /^commits\/([\w-]+)\/status$/,
      (sha) => {
        const undo = github.pulls.find((one) => headOf(one) === sha);
        const context = { context: "test-guard", target_url: "" };
        return undo && { statuses: [{ ...context, ...guardOf(undo) }] };
      },
    ],
    [
      /^commits\/([\w-]+)$/,
      (ref = "") => {
        const [own, ...parents] = git("rev-list", "--parents", "-1", ref).split(" ");
        return { sha: own, parents: parents.map((one) => ({ sha: one })) };
      },
    ],
  ];
  const read = (path: string): string | undefined => {
    for (const [pattern, reply] of reads) {
      const found = pattern.exec(path);
      const said = found && reply(...found.slice(1));
      if (said) return typeof said === "string" ? said : JSON.stringify(said);
    }
    return undefined;
  };
  const commands: Record<string, (args: string[]) => string | undefined> = {
    "pr view": (args) => {
      const number = args[2] ?? "";
      if (args.includes("mergeCommit")) {
        const oid = github.merged.get(Number(number));
        return JSON.stringify({ mergeCommit: oid ? { oid } : null });
      }
      return number === String(PR) ? undefined : JSON.stringify(view(pull(number)));
    },
    "pr list": (args) => {
      const branch = flag(args, "--head");
      if (!branch.startsWith("istack/undo-")) return undefined;
      return JSON.stringify(github.pulls.filter((one) => one.branch === branch).map(view));
    },
    "pr create": (args) => {
      const branch = flag(args, "--head");
      if (!branch.startsWith("istack/undo-")) return undefined;
      if (github.pulls.some((one) => one.branch === branch && one.state === "OPEN"))
        throw new Error(`a pull request for branch "${branch}" into branch "main" already exists`);
      const head = git("rev-parse", `refs/heads/${branch}`);
      const number = 201 + github.pulls.length;
      const said = { title: flag(args, "--title"), body: flag(args, "--body") };
      const base = flag(args, "--base");
      github.pulls.push({ number, branch, ...said, state: "OPEN", base, head, labelled: false });
      return `https://github.com/${FAKE_REPO}/pull/${number}\n`;
    },
    "pr merge": (args) => {
      if (args[2] === String(PR)) return undefined;
      const undo = pull(args[2] ?? "");
      if (view(undo).mergeStateStatus !== "CLEAN" || undo.state !== "OPEN")
        throw new Error("GraphQL: the base branch policy prohibits the merge (HTTP 405)");
      if (flag(args, "--match-head-commit") !== headOf(undo))
        throw new Error("Head branch was modified. Review and try again.");
      world.mergeUndo();
      return "";
    },
    "pr close": (args) => {
      pull(args[2] ?? "").state = "CLOSED";
      return "";
    },
    "issue view": (args) => {
      const other = github.issues.get(Number(args[2]));
      return other && JSON.stringify({ ...other, labels: other.labels.map((name) => ({ name })) });
    },
    "issue reopen": (args) => {
      const other = github.issues.get(Number(args[2]));
      if (other) other.state = "OPEN";
      else w.github.issue = { ...w.github.issue, state: "OPEN" };
      return "";
    },
  };
  const gh: Gh = async (args) => {
    github.calls.push(args);
    await github.before(args);
    const said =
      args[0] === "api"
        ? read(args.at(-1)?.replace(API, "") ?? "")
        : commands[args.slice(0, 2).join(" ")]?.(args);
    const out = said ?? (await m.gh(args));
    await github.after(args);
    return out;
  };
  const newUndos = () =>
    new Undos({ runner: new Runner({ ...w.runner.deps, gh }), repo: FAKE_REPO, pollMs: 20 });

  let undos = newUndos();
  const world = {
    ...{ m, w, github, gh, git, tip, change, at, newUndos },
    pass: (ms: number) => m.pass(ms),
    /** The files of the default branch, or of a commit, each with its text. */
    files: (of = "main") =>
      Object.fromEntries(
        git("ls-tree", "-r", "--name-only", of)
          .split("\n")
          .map((name) => [name, git("show", `${of}:${name}`)]),
      ),
    /** Someone's own commit on the default branch: `null` deletes a file. */
    onMain(files: Record<string, string | null>, check: Check = "success", title = "By hand") {
      at("fetch", "-q", "origin", "main");
      at("checkout", "-q", "-B", "main", "origin/main");
      change(files, title);
      land("main");
      github.main.set(tip(), check);
      return tip();
    },
    /** The user takes a merge out themselves. */
    revertByHand(commit: string, check: Check = "success") {
      at("fetch", "-q", "origin", "main");
      at("checkout", "-q", "-B", "main", "origin/main");
      at("revert", "--no-edit", "-m", "1", commit);
      land("main");
      github.main.set(tip(), check);
    },
    /** Someone adds a commit of their own to an undo's branch, under the engine's own words. */
    addToUndo(pr: number) {
      at("fetch", "-q", "origin", `istack/undo-${pr}`);
      at("checkout", "-q", "FETCH_HEAD");
      change({ "extra.txt": "more\n" }, `Undo pull request #${pr}`);
      land(`istack/undo-${pr}`);
    },
    /** The undo's PR merged, by the engine or by the user. */
    mergeUndo(check: Check = "success") {
      const undo = github.pulls.at(-1) as UndoPull;
      headOf(undo);
      undo.state = "MERGED";
      const commit = merge(undo.branch, undo.number);
      github.main.set(commit, check);
      return commit;
    },
    /**
     * A ticket whose PR (`number + 100`) iStack merged, with the user's yes still standing: `files` on
     * top of the default branch, whose checks then come to `check`.
     */
    merged(
      number: number,
      files: Record<string, string | null>,
      check: Check = "failure",
      pr = number + 100,
    ) {
      at("fetch", "-q", "origin", "main");
      at("checkout", "-q", "-B", "work", "origin/main");
      change(files, `Work of #${number}`);
      land(`work-${number}`);
      const commit = merge(`work-${number}`, pr);
      git("update-ref", "-d", `refs/heads/work-${number}`);
      github.main.set(commit, check);
      github.merged.set(pr, commit);
      const labels = ["type:docs", "risk:low", "size:S", "complexity:low", "status:triage"];
      const filed = { ...issue(number, labels), title: `Ticket ${number}`, body: `Do ${number}.` };
      if (number !== TICKET) github.issues.set(number, { ...filed, state: "CLOSED" });
      w.inStore((store) => {
        if (!store.ticket(FAKE_REPO, number))
          seedInReview(store, FAKE_REPO, w.dir, number, `Ticket ${number}`);
        const now = m.now();
        const row = { repo: FAKE_REPO, number, pr, head: commit, state: "merged" as const };
        const at = now.toISOString();
        const rest = { why: null, tries: 0, next_at: at, claimed_at: at, proof: null };
        store.putMerge({ ...row, ...rest });
        store.watchMerge(row, now);
        store.setState(FAKE_REPO, number, "merged", now);
      });
      return commit;
    },
    /** The world's own ticket, #7: reviewed, and its PR #107 merged by the engine itself. */
    async merge107(check: Check = "failure") {
      await w.review();
      await m.newMerges({ gh }).poll();
      const commit = github.merged.get(PR);
      if (!commit) throw new Error(`not merged: ${m.row()?.why}`);
      github.main.set(commit, check);
      return commit;
    },
    row: (pr = PR) => w.inStore((store) => store.mainWatch(FAKE_REPO, pr)),
    state: (number = TICKET) => w.inStore((store) => store.ticket(FAKE_REPO, number)?.state),
    /** Looks `times` times, as far apart as the engine leaves between looks. */
    async look(times = 1, by = undos) {
      for (let i = 0; i < times; i++) {
        await by.poll();
        m.pass(5 * MINUTE);
      }
    },
    /** Looks until a look asks GitHub for nothing new and changes nothing. */
    settle: () => world.look(8),
    /** Another engine takes over from this one, which is gone. */
    restart() {
      undos = newUndos();
      return undos;
    },
    undo: () => github.pulls.at(-1),
    /** Every call that changes something on GitHub, but the merges of `merge107`. */
    writes: () =>
      github.calls
        .filter(([noun, verb]) => noun !== "api" && !["view", "list", "diff"].includes(verb ?? ""))
        .map((args) => args.slice(0, 3).join(" "))
        .filter((call) => call !== `pr merge ${PR}`),
    pushes: () =>
      existsSync(pushLog)
        ? readFileSync(pushLog, "utf8")
            .split("\n")
            .filter((line) => line && !line.startsWith("refs/heads/istack/7/"))
            .map((line) => line.split(" ") as [string, string, string])
        : [],
    held: async () => (await m.setting()).held,
    board: async () => (await m.ask("GET", ROUTES.conductorBoard)).body as Board,
    async close() {
      await undos.stop();
      await m.close();
    },
  };
  await m.set("on");
  return world;
}

export type UndoWorld = Awaited<ReturnType<typeof undoWorld>>;
