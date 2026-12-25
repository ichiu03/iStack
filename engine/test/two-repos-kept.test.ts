// What becomes of work, words and an undo that name another of the user's repos (engine/src/private-names.ts):
// what is saved of a run leaves them out, so the next run isn't refused for them again; a comment goes up
// without its words; an undo waits. And whoever changes what keeps two repos apart needs the user.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { ASKS, type CantDoWorld, cantDoWorld, ends } from "../../test-support/cant-do-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type GroupWorld, groupWorld, PLAIN } from "../../test-support/group-world.ts";
import { answer, fixClaude, openedWorld, PR_BODY } from "../../test-support/review-world.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import type { IsolationPlaces } from "../src/conductor/isolation.ts";
import { changeRisk } from "../src/conductor/risk.ts";
import { readLedger } from "../src/ledger/ledger.ts";
import { apart, guarded } from "../src/private-names.ts";
import { type Repos, readRepos } from "../src/repos.ts";
import { LEFT_OUT } from "../src/review/comment.ts";

const SECOND = "octo/second";
const FLOW = { timeout: 60_000 };
const REPOS: Repos = { own: FAKE_REPO, others: [{ repo: SECOND, on: true }] };
/** The guard as an engine on iStack's own repo has it, with GitHub saying that the other is private. */
const names = (repos = async () => REPOS) => apart(async () => "private\n", repos);

describe("a run whose work names the other repo", FLOW, () => {
  let x: CantDoWorld;
  beforeEach(async () => {
    x = await cantDoWorld();
    Object.assign(x.runner.deps.isolation, { apart: names() } satisfies Partial<IsolationPlaces>);
  });
  afterEach(() => x.close());
  const commit = (message: string) =>
    `git add . && git -c user.name=w -c user.email=w@example.com commit -qm '${message}'\n`;
  /** The window's words, the brief and the log of every run: what may tell an agent of another repo. */
  const told = async () => {
    const logs = x.attempts().map((run) => readFile(run.log, "utf8"));
    const { again } = await x.shown();
    return [again?.why ?? "", await x.brief(), ...(await Promise.all(logs))].join("\n");
  };

  it("is refused once: the next goes on from the rest, and is told what was left out and why", async () => {
    const first = await x.run(`echo good > good.txt
${commit("Its work")}echo fine > fine.txt
${commit(`As ${SECOND} has it`)}echo 'As ${SECOND}.' > notes.md; mkdir -p docs/${SECOND}; echo it > docs/${SECOND}/a.md
echo rest > rest.txt\n${ASKS}${ends()}`);
    expect(first).toMatchObject({ outcome: "failed", pr: null });
    expect(first.reason).toContain("couldn't open its PR: its commits name another of your repos");
    expect(x.saved()).toEqual(expect.arrayContaining(["good.txt", "fine.txt", "rest.txt"]));
    expect(x.saved().join()).not.toMatch(/notes|second/);
    const why = (await x.shown()).again?.why ?? "";
    expect(why).toContain("What it made names another of your repos, so iStack sent none of it");
    expect(why).toContain("notes.md (it names another of your repos)");
    expect(why).toContain("a file (it names another of your repos)"); // whose path names it isn't said
    expect(why).toContain("something in them names another of your repos");

    const second = await x.run(`git log --format=%s > "$here/log"
git status --porcelain -uall > "$here/seen"\n${commit("The rest")}${ASKS}${ends()}`);
    expect(second).toMatchObject({ outcome: "pr", reason: null });
    expect(await readFile(x.file("log"), "utf8")).toMatch(/^Its work\n/);
    expect(await readFile(x.file("seen"), "utf8")).toBe("?? fine.txt\n?? rest.txt\n");
    const brief = (await x.brief()).replace(/\s+/g, " ");
    expect(brief).toContain("notes.md (it names another of your repos)");
    expect(await told()).not.toMatch(/octo\/?second/i);
  });

  it("is saved whole when GitHub says that anyone can read that one", async () => {
    Object.assign(x.runner.deps.isolation, {
      apart: apart(
        async () => "public\n",
        async () => REPOS,
      ),
    });
    await x.run(`echo 'As ${SECOND}.' > notes.md\n${ends()}`);
    expect(x.saved()).toContain("notes.md");
  });

  it("isn't a failed try when the settings can't be read at all as it ends", async () => {
    const settings = x.file("no-file");
    await mkdir(settings);
    Object.assign(x.runner.deps.isolation, {
      apart: names(() => readRepos(settings, FAKE_REPO)),
    });
    const run = await x.run(`echo good > good.txt\n${commit("Its work")}${ASKS}${ends()}`);
    expect(run).toMatchObject({ outcome: "outside", pr: null });
    expect(run.reason).toContain("the settings file can't be read (EISDIR)");
    expect(x.failures()).toBe(0);
  });
});

it(
  "a run's row in the ledger says whose it is, when that isn't iStack's own repo",
  FLOW,
  async () => {
    const { w } = await openedWorld([]); // on a repo that isn't the one the registry names
    const [row] = await readLedger(w.file("ledger.jsonl"));
    await w.close();
    expect(row).toMatchObject({ kind: "attempt", ticket: w.key.number, repo: FAKE_REPO });
  },
);

describe("a comment whose words name the other repo", FLOW, () => {
  let g: GroupWorld;
  afterEach(() => g?.close());
  /** A pull request that a check failed with those words, behind the guard. */
  async function checked(...answers: unknown[]) {
    g = await groupWorld(answers, PLAIN, { realFixes: true });
    Object.assign(g.w.runner.deps, { gh: guarded(g.w.runner.deps.gh, names()) });
    await g.review();
  }
  const comments = () => g.w.github.comments.map(({ body }) => body);

  it("goes up without them when a check wrote it, saying where they are, and only once", async () => {
    const fail = answer("fix", ["major"]) as { summary: string };
    await checked({ ...fail, summary: `As ${SECOND} does it.` });
    await g.w.reviews.poll();
    const [comment = "", ...more] = comments();
    expect(more).toEqual([]);
    expect(comment).toMatch(
      /^<!-- istack:review -->\n<!-- istack:review-head [0-9a-f]{40} -->\n###/,
    );
    expect(comment).toContain(LEFT_OUT);
    expect(comment).not.toMatch(/octo|does it/);
    expect(g.last()?.comment).toContain("does it"); // the window has them
  });

  it("does so too when the builder disputes what a check found", async () => {
    await checked(answer("fix", ["major"]), answer("ship"), answer("ship"), answer("ship"));
    await fixClaude(g.w, PR_BODY, false, { disputed: `Problem 1. As ${SECOND} does it.` });
    await g.w.run();
    await g.review();
    await g.w.reviews.poll();
    const said = comments().filter((one) => one.includes("istack:dispute"));
    expect(said).toEqual([expect.stringContaining(`isn't a problem. ${LEFT_OUT}`)]);
    expect(said.join()).not.toMatch(/octo|does it/);
  });
});

describe("an undo while the settings' line on a repo can't be read", FLOW, () => {
  let u: UndoWorld;
  afterEach(async () => {
    vi.restoreAllMocks();
    await u.close();
  });

  it("pushes nothing, says which line it is, and goes on once that is put right", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    u = await undoWorld();
    const settings = `${u.w.file("settings")}-of-repos`;
    await writeFile(settings, "repo.octo=on\n");
    const isolation = u.w.runner.deps.isolation;
    Object.assign(isolation, { apart: names(() => readRepos(settings, FAKE_REPO)) });
    u.merged(9, { "nine.txt": "9" });
    await u.look(3);
    expect(u.pushes()).toEqual([]);
    expect(errors).toHaveBeenCalled();
    const says = (await u.board()).main?.says;
    expect(says).toContain("Its undo waits: line 1 of the settings file names no GitHub repo");
    await writeFile(settings, `repo.${SECOND}=on\n`);
    await u.settle();
    expect(u.undo()?.state).toBe("MERGED");
  });
});

it.each([
  "engine/src/repos.ts",
  "engine/src/private-names.ts",
  "engine/src/kept-places.ts",
  ".claude/skills/alfred/whose.sh",
  ".claude/skills/alfred/file-drafts.sh",
])(
  "a change to %s, which keeps two repos apart, is high risk and needs the label",
  async (path) => {
    expect(await readFile(new URL(`../../${path}`, import.meta.url), "utf8")).not.toBe("");
    const file = { filename: path, status: "modified", patch: "" };
    expect(await changeRisk("low", [file])).toMatchObject({ level: "high" });
    expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
  },
);
