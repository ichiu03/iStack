// One big ticket from the user's words to its merge: each step has tests of its own, and this one shows that
// they join up. The whole engine as main.ts makes it, asked only by HTTP, as the window asks it; git is real,
// GitHub and claude are pretend. Every check waits for the test's yes, so what stands before it can be seen.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { fakes } from "../../test-support/alfred-world.ts";
import { engineOver, FLOW, RepoGithub, SOON } from "../../test-support/both-repos-world.ts";
import { ends } from "../../test-support/cant-do-world.ts";
import { until } from "../../test-support/going-world.ts";
import { PieceGithub } from "../../test-support/piece-github.ts";
import { byTitle, part, WHOLE } from "../../test-support/piece-world.ts";
import { askEngine, OWN, ownRegistry } from "../../test-support/repo-pair.ts";
import { ReviewGithub } from "../../test-support/review-world.ts";
import type { RunWorld } from "../../test-support/worker-fake.ts";
import { type AlfredState, type Board, ROUTES, UNDO_MS } from "../src/api.ts";
import { Merges } from "../src/conductor/merges.ts";
import { Pieces } from "../src/conductor/pieces.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import type { Gh } from "../src/gh.ts";
import type { Reviewer, ReviewInput } from "../src/review/port.ts";

const STEP = { ...SOON, interval: 200 };
/** The number Alfred's pretend GitHub gives its first issue, and the branch that ticket's work goes to. */
const NUMBER = 41;
const BRANCH = `istack/${NUMBER}/claude-code/1`;
const TITLE = "Show how many tickets wait in the title";
const GOAL = 'The window\'s title says how many tickets wait for the user, such as "iStack (3)".';
/** The titles of the three pull requests, as the builder below gives them. */
const CHECKED = ["Title 1", "Title 2", "The whole"];

const PR_TEXT = `## What and why
The title counts what waits.

## Done criteria and proof
- C1 \`pnpm test\` covers it.
- C2 \`pnpm test\` covers it.

## Test changes
None
`;
/** The builder's one run: a part, the next once the test says so, and then the rest once it says so again. */
const BUILDS = `${part(1)}${until("second")}${part(2)}${until("rest")}${WHOLE}
cp "$here/pr-text.md" "$box/pr-body.md"
${ends()}`;

/** A `claude` that is Alfred when he is asked, and the builder when a run starts it. */
async function pretendClaude({ dir, bin }: RunWorld) {
  await writeFile(join(dir, "builds"), BUILDS);
  await writeFile(join(dir, "pr-text.md"), PR_TEXT);
  await rename(join(bin, "claude"), join(bin, "claude-alfred"));
  const claude = `#!/bin/sh
case "$*" in *--json-schema*) exec '${join(bin, "claude-alfred")}' "$@";; esac
here='${dir}'
cat > "$here/brief.md"
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
. "$here/builds"
`;
  await writeFile(join(bin, "claude"), claude, { mode: 0o755 });
}

/** The reviewer, which says of each pull request that it is right once the test calls `yes`. */
function heldReviewer() {
  const asked = new Map<string, () => void>();
  const seen: ReviewInput[] = [];
  const held = (title: string) => () =>
    new Promise<"ship">((ship) => asked.set(title, () => ship("ship")));
  const by = byTitle(Object.fromEntries(CHECKED.map((title) => [title, held(title)])), seen);
  // A medium ticket's check has to say what makes the change safe as well.
  const safety = { status: "proven", fact: "Nothing else sets the title.", why: "rest.md:1" };
  const reviewer: Reviewer = {
    name: by.name,
    async review(input) {
      const said = await by.review(input);
      return { ...said, raw: { ...(said.raw as object), safety } };
    },
  };
  return { reviewer, seen, asked };
}

const after = (args: string[], name: string) => args[args.indexOf(name) + 1] ?? "";

/** One GitHub made of three: Alfred's has the issues, and the small and the big pull requests have one each. */
async function pretendGithub(
  { w, file, github }: Awaited<ReturnType<typeof fakes>>,
  now: () => Date,
) {
  await mkdir(file("small"));
  const small = new PieceGithub(file("small"), w.origin, w.prsFile);
  const pr = new ReviewGithub(w.origin, w.prsFile, NUMBER);
  const big = Object.assign(new RepoGithub(OWN, w, now), { github: pr });
  let opened = false;
  /** Whether a call names a small one's branch, or its number, commit or CI run. */
  const isSmall = (call: string) =>
    call.includes("/piece/") ||
    small.prs.some(({ number, sha }) =>
      new RegExp(`\\b(${number}|${sha}|${Number.parseInt(sha.slice(0, 8), 16)})\\b`).test(call),
    );
  const create = async (args: string[]) => {
    pr.pr.title = after(args, "--title");
    pr.pr.body = readFileSync(after(args, "--body-file"), "utf8");
    opened = true;
    return big.gh(args);
  };
  /** As GitHub does: only the commit it was asked for, and what its text closes is closed. */
  const merge = async (args: string[]) => {
    if (after(args, "--match-head-commit") !== pr.head) throw new Error("Head branch was modified");
    pr.merge();
    big.mergedAt = now().toISOString();
    const closes = [...pr.pr.body.matchAll(/^Closes #(\d+)$/gm)].map(([, number]) =>
      Number(number),
    );
    const was = await github();
    const issues = was.issues.map((one) =>
      closes.includes(one.number) ? { ...one, state: "CLOSED" } : one,
    );
    // Renamed into place, or the engine could read it half-written.
    await writeFile(file("github.new"), JSON.stringify({ ...was, issues }));
    await rename(file("github.new"), file("github.json"));
    return "";
  };
  const gh: Gh = async (args) => {
    const call = args.join(" ");
    if (/^(issue|label) /.test(call) || call === `api repos/${OWN}`)
      return (await promisify(execFile)(join(w.bin, "gh"), args, { env: w.env })).stdout;
    if (isSmall(call)) return small.gh(args);
    if (call.startsWith("pr create ")) return create(args);
    return call.startsWith("pr merge ") ? merge(args) : big.gh(args);
  };
  return {
    gh,
    /** CI's result on the big pull request. */
    ci: (result: typeof pr.ci) => {
      pr.ci = result;
    },
    issues: async () =>
      (await github()).issues.map(({ number, title, state }) => ({ number, title, state })),
    /** Every pull request there is, oldest first. */
    prs: () => [
      ...small.prs.map(({ title, base, state }) => `${title} into ${base}: ${state}`),
      ...(opened ? [`${pr.pr.title} into main: ${pr.pr.state}`] : []),
    ],
    /** The commits a branch has since `from`, oldest first. */
    commits: (from: string, branch: string) =>
      pr.git("log", "--reverse", "--format=%s", `${from}..${branch}`).split("\n").filter(Boolean),
    main: () => pr.git("rev-parse", "main"),
  };
}

/** Waits until one of the engine's watches has had a whole look, so what it would do as things stand is done. */
async function looks(watch: { prototype: { poll(): Promise<void> } }) {
  const look = vi.spyOn(watch.prototype, "poll");
  await expect.poll(() => look.mock.calls.length, STEP).toBeGreaterThan(1);
  look.mockRestore();
}

let close = async () => {};
afterEach(() => close());

/** The engine, whose Alfred drafts one ticket of medium risk, on that GitHub and with that claude. */
async function world() {
  const body = await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8");
  const drafts = [{ title: TITLE, type: "feature", body: body.trim() }];
  const alfred = await fakes([{ answer: { say: "One ticket.", question: null, drafts } }]);
  const { w, file } = alfred;
  await writeFile(file("agents.yaml"), await ownRegistry());
  await pretendClaude(w);
  const { reviewer, seen, asked } = heldReviewer();
  const clock = { ahead: 0 };
  const now = () => new Date(Date.now() + clock.ahead);
  const github = await pretendGithub(alfred, now);
  const start = () =>
    engineOver({
      ...{ dir: w.dir, gh: github.gh, env: w.env, remote: () => w.origin, now },
      reviewers: [reviewer],
    });
  let engine = await start();
  close = async () => {
    for (const yes of asked.values()) yes();
    await engine.stop();
  };
  // How often it looks at what a run that works has handed in: every 5 s for real.
  Object.assign(engine.runner.deps.timing ?? {}, { partsMs: 100 });
  const ask = (method: string, path: string, body?: object) =>
    askEngine(engine.port, method, path, body);
  const shown = async () => {
    const { tickets } = (await ask("GET", ROUTES.conductorBoard)).body as Board;
    return tickets.find(({ number }) => number === NUMBER);
  };
  return {
    ...{ github, seen, ask, shown },
    /** Where Alfred's request stands, once it has come to `phase`. */
    async alfred(phase: AlfredState["phase"]) {
      const state = async () => (await ask("GET", ROUTES.alfred)).body as AlfredState;
      await expect.poll(async () => (await state()).phase, STEP).toBe(phase);
      return state();
    },
    pass: (ms: number) => {
      clock.ahead += ms;
    },
    brief: () => readFileSync(file("brief.md"), "utf8"),
    /** Waits until the check of the pull request with this title is asked for, which then waits for `yes`. */
    checks: (title: string) => expect.poll(() => [...asked.keys()], STEP).toContain(title),
    yes: (title: string) => asked.get(title)?.(),
    /** iStack is quit, and opened again on the same files. */
    async reopen() {
      await engine.stop();
      engine = await start();
    },
    /** The builder goes on from where it waits. */
    goOn: (name: string) => writeFile(file(name), ""),
  };
}

it(
  "goes from the user's words through two small parts and a big pull request to done",
  FLOW,
  async () => {
    const { github, ...w } = await world();
    const base = github.main();
    const onBranch = () => github.commits(base, BRANCH);
    const onMain = () => github.commits(base, "main");
    const parts = (...states: string[]) =>
      states.map((state, i) => `Title ${i + 1} into ${BRANCH}: ${state}`);
    await w.ask("PUT", ROUTES.autoMerge, { auto_merge: "on" });

    // Alfred drafts it. GitHub has nothing of it until the user files it, which is their first yes.
    await w.ask("POST", ROUTES.alfredSend, { text: "show what waits in the title" });
    const { request, version } = await w.alfred("drafted");
    expect(await github.issues()).toEqual([]);
    await w.ask("POST", ROUTES.alfredFile, { request, version });
    await w.alfred("filed");
    expect(await github.issues()).toEqual([{ number: NUMBER, title: TITLE, state: "OPEN" }]);

    // The filed ticket waits for the second yes, the window's Approve, and starts once that can't be undone.
    const waits = await w.shown();
    expect(waits).toMatchObject({ state: "awaiting_approval", category: "needs_yes" });
    const its = { repo: OWN, number: NUMBER, version: waits?.waiting?.version };
    const approved = await w.ask("POST", ROUTES.conductorApprove, { ...its, start: true });
    expect(approved).toMatchObject({ status: 200, body: { state: "approved" } });
    w.pass(UNDO_MS);

    // The first part has a pull request of its own, and goes in only once its check said yes.
    await w.checks("Title 1");
    await looks(Pieces);
    expect(w.brief()).toContain(GOAL);
    expect(github.prs()).toEqual(parts("OPEN"));
    expect(onBranch()).toEqual([]);
    w.yes("Title 1");
    await expect.poll(github.prs, STEP).toEqual(parts("MERGED"));
    expect(onBranch()).toEqual(["Part 1"]);
    expect(await w.shown()).toMatchObject({ state: "running", category: "working", pr: null });

    // So does the second, which the same run hands in after that.
    await w.goOn("second");
    await w.checks("Title 2");
    await looks(Pieces);
    expect(github.prs()).toEqual(parts("MERGED", "OPEN"));
    expect(onBranch()).toEqual(["Part 1"]);
    w.yes("Title 2");
    await expect.poll(github.prs, STEP).toEqual(parts("MERGED", "MERGED"));
    expect(onBranch()).toEqual(["Part 1", "Part 2"]);
    expect(await w.shown()).toMatchObject({ state: "running", category: "working", pr: null });

    // The run ends, and all its work is one big pull request, which gets its final check once CI is green,
    // though iStack was quit and opened again while that ran.
    github.ci("pending");
    await w.goOn("rest");
    await expect.poll(async () => (await w.shown())?.state, STEP).toBe("in_review");
    const landed = parts("MERGED", "MERGED");
    expect(github.prs()).toEqual([...landed, "The whole into main: OPEN"]);
    expect(onBranch()).toEqual(["Part 1", "Part 2", "The rest"]);
    await looks(Reviews);
    await w.reopen();
    github.ci("green");
    await w.checks("The whole");
    await looks(Merges);
    expect(w.seen.map(({ pr, proof }) => [pr.title, proof.ci.state])).toEqual(
      CHECKED.map((title) => [title, "green"]),
    );
    const one = { attempt: 1, outcome: "pr" };
    expect(await w.shown()).toMatchObject({ category: "working", run: { attempt: one } });
    expect(onMain()).toEqual([]);

    // That yes is all it waited for: iStack merges it, and the ticket is done.
    w.yes("The whole");
    await expect.poll(async () => (await w.shown())?.state, STEP).toBe("merged");
    expect(github.prs()).toEqual([...landed, "The whole into main: MERGED"]);
    expect(onMain()).toEqual(["Part 1", "Part 2", "The rest"]);
    expect(await w.shown()).toMatchObject({ category: "shipped", pr: 100 + NUMBER });
    await expect
      .poll(github.issues, STEP)
      .toEqual([{ number: NUMBER, title: TITLE, state: "CLOSED" }]);
    // Said only once GitHub showed that the merge is the one iStack asked for.
    await expect
      .poll(async () => (await w.shown())?.why_merged ?? "", STEP)
      .toContain("iStack merged it by itself. It was medium risk");
  },
);
