// What a finished change's own files do to merging by itself: they raise its risk, show it can't be
// undone, or clash with another open PR. Over a real store, git and the engine's routes, with a fake gh
// (test-support/merge-world.ts), whose second PR, #105 of ticket #5, was opened first.
import { execFileSync } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { seedInReview } from "../../test-support/review-seed.ts";
import { answer, BRANCH, PR, TICKET } from "../../test-support/review-world.ts";
import { type CatchUpWaiting, ROUTES } from "../src/api.ts";
import { Merges } from "../src/conductor/merges.ts";
import type { Gh } from "../src/gh.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
beforeEach(async () => {
  m = await mergeWorld([answer("ship"), answer("ship"), answer("ship")]);
});
afterEach(() => m.close());

async function ready() {
  await m.w.review();
  await m.set("on");
}

/** A look after everything kept from the last one has run out. */
async function look(merges: Merges = m.merges) {
  m.pass(5 * MINUTE);
  await merges.poll();
  return m.row()?.why ?? null;
}

const leftAlone = () =>
  expect({ asked: m.asked(), state: m.state() }).toEqual({ asked: [], state: "in_review" });

const onBoard = async () => (await m.w.board()).tickets.find((one) => one.number === TICKET);
const inReport = async (): Promise<CatchUpWaiting | undefined> =>
  (await m.catchUp()).waiting.find((one) => one.number === TICKET);

const relabel = (risk: string) => {
  const { issue } = m.w.github;
  issue.labels = issue.labels.map((one) => (one.startsWith("risk:") ? `risk:${risk}` : one));
};

const WORKFLOW = ".github/workflows/new.yml";
/** The user's label, so that only the risk holds a workflow back. */
const approveTests = () => {
  const label = { name: "tests-approved" };
  m.github.view.labels = [label];
  const at = "2026-12-22T00:00:00Z";
  m.github.events = [{ event: "labeled", label, actor: { type: "User" }, created_at: at }];
};

describe("a change's real files", FLOW, () => {
  it.each(["low", "medium"])("make a %s ticket's PR wait, and say which did", async (label) => {
    await ready();
    relabel(label);
    approveTests();
    m.github.files = [
      { filename: "page-1.md", status: "added" },
      { filename: WORKFLOW, status: "added" },
    ];
    const why = `it changes ${WORKFLOW}, which is high risk though its ticket says ${label}, so it waits for you`;
    expect(await look()).toBe(why);
    leftAlone();
    expect((await onBoard())?.run?.merge_wait).toBe(why);
    expect(await inReport()).toMatchObject({ not_merged: `Not merged: ${why}.`, merging: false });

    // Nor does the report leave it out while the user merges by hand.
    await m.set("off");
    expect((await inReport())?.not_merged).toMatch(
      /^Merging by itself is off, .*Look closely: it changes \.github\/workflows\/new\.yml, which is high/,
    );
  });

  it("let a low ticket's PR through as medium, and the report says it was raised", async () => {
    await ready();
    m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
    expect((await m.catchUp()).merged).toMatchObject([
      { notes: ["it changes AGENTS.md, which is medium risk though its ticket says low"] },
    ]);
  });

  it("make it wait when they, or the rules, can't be read", async () => {
    await ready();
    const riskFile = m.w.file("risk.yaml");
    const merges = new Merges({
      runner: { deps: { ...m.w.runner.deps, gh: m.gh }, now: m.now } as never,
      ...{ repo: FAKE_REPO, riskFile },
    });
    const unreadable = /^the risk rules \(\.istack\/risk\.yaml\) can't be read, .*waits for you$/;
    expect(await look(merges)).toMatch(unreadable);
    await writeFile(riskFile, "levels:\n  high: nonsense\n");
    expect(await look(merges)).toMatch(unreadable);
    await rm(riskFile);
    m.github.files = [];
    expect(await look()).toMatch(/^GitHub doesn't list all the files it changes, .*waits for you$/);
    leftAlone();
  });
});

describe("a change that can't be undone", FLOW, () => {
  const says = (what: string) => `it can't be undone (${what}), so it waits for you`;

  it("waits when its PR says one-way, also once a later edit says otherwise", async () => {
    const { pr } = m.w.github;
    const { body } = pr;
    pr.body = `${body}\n## Risk and rollback\n**Door:** one-way (it drops the old rows).\n`;
    await m.w.review(); // the watch has seen it: a fix run may rewrite the description now
    pr.body = `${body}\n## Risk and rollback\n**Door:** two-way\n`;
    await m.set("on");
    const why = says("its pull request says so");
    expect(await look()).toBe(why);
    expect((await onBoard())?.run?.merge_wait).toBe(why);
    leftAlone();
  });

  it("waits when its ticket is marked, however low its risk", async () => {
    await ready();
    const { issue } = m.w.github;
    const { body } = issue;
    issue.body = `${body}\n**Door:** one-way\n`;
    expect(await look()).toBe(says("its ticket says so"));
    issue.body = body;
    relabel("low");
    expect(await look()).toBe(says("its ticket says so"));
    leftAlone();
  });

  it("waits when a changed file shows it, and the report says so with merging off", async () => {
    await ready();
    const file = { filename: "scripts/clean.sql", status: "added", changes: 1 };
    Object.assign(m.github, { files: [{ ...file, patch: "@@ -0,0 +1 @@\n+DROP TABLE users;" }] });
    expect(await look()).toBe(says("scripts/clean.sql deletes data"));
    leftAlone();
    await m.set("off");
    expect((await inReport())?.not_merged).toMatch(/can't be undone \(scripts\/clean\.sql deletes/);
  });
});

describe("two open PRs that changed the same file", FLOW, () => {
  /** PR #105, opened first, by ticket #5's run. */
  const first = { state: "OPEN", files: ["shared.md"] };
  let updates: string[][];
  let refuse: Error | null;
  let merges: Merges;

  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      ...{ cwd: m.w.file("author"), encoding: "utf8" },
    }).trim();
  const lines = (over: Record<number, string>) =>
    Array.from({ length: 20 }, (_, i) => `${over[i + 1] ?? `line ${i + 1}`}\n`).join("");
  /** Commits `files` on top of a branch, after merging `main` into it. */
  async function commit(branch: string, files: Record<string, string>) {
    git("fetch", "-q", "origin");
    git("checkout", "-q", "-B", "work", `origin/${branch}`);
    git("merge", "-q", "--no-edit", "origin/main");
    for (const [name, text] of Object.entries(files))
      await writeFile(join(m.w.file("author"), name), text);
    git("add", ".");
    if (Object.keys(files).length) git("commit", "-qm", "a change");
    git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  }

  const gained = (head: string) => {
    const names = m.w.github.git("diff", "--name-only", `${head}...main`).split("\n");
    return names.filter(Boolean).map((filename) => ({ filename, status: "modified" }));
  };
  const update = async (args: string[]) => {
    updates.push(args);
    if (refuse) throw refuse;
    await commit(BRANCH, {});
    return {};
  };
  /** What GitHub answers about the other PR and of the two branches. */
  const ANSWERS: [RegExp, (args: string[], found: string) => unknown][] = [
    [/^pr view 105 /, () => ({ state: first.state })],
    [
      /\/pulls\/105\/files/,
      () => [first.files.map((filename) => ({ filename, status: "modified" }))],
    ],
    [/\/compare\/([0-9a-f]{40})\.\.\.main$/, (_, head) => ({ files: gained(head) })],
    [/\/pulls\/107\/update-branch /, update],
  ];
  const gh: Gh = async (args) => {
    for (const [pattern, said] of ANSWERS) {
      const match = pattern.exec(args.join(" "));
      if (match) return JSON.stringify(await said(args, match[1] ?? ""));
    }
    return m.gh(args);
  };

  beforeEach(async () => {
    Object.assign(first, { state: "OPEN", files: ["shared.md"] });
    updates = [];
    refuse = null;
    merges = m.newMerges({ gh });
    await commit("main", { "shared.md": lines({}) });
    await commit(BRANCH, { "shared.md": lines({ 20: "ours" }) });
    m.w.inStore((store) => seedInReview(store, FAKE_REPO, m.w.dir, 5, "The first"));
    await ready();
  });

  /** The first PR goes in, as the store sees it or before that. */
  async function firstMerges(known = true) {
    await commit("main", { "shared.md": lines({ 1: "theirs" }) });
    first.state = "MERGED";
    if (known) m.w.inStore((store) => store.setState(FAKE_REPO, 5, "merged", m.now()));
  }

  it.each([true, false])(
    "go in one by one: the later waits, is checked again on both, then merges (told: %s)",
    async (known) => {
      const head = m.w.github.head;
      const why =
        "PR #105 (ticket #5) was opened first and changes shared.md too, so it waits for that one to merge";
      expect(await look(merges)).toBe(why);
      expect(await look(merges)).toBe(why);
      leftAlone();
      expect((await onBoard())?.run?.merge_wait).toBe(why);

      await firstMerges(known);
      expect(await look(merges)).toBe(
        "since it was checked, main gained changes to shared.md too, so iStack updates its branch and checks it again",
      );
      const path = `repos/${FAKE_REPO}/pulls/${PR}/update-branch`;
      expect(updates).toEqual([
        ["api", "--method", "PUT", path, "-f", `expected_head_sha=${head}`],
      ]);
      const both = m.w.github.head;
      expect(both).not.toBe(head);
      await look(merges); // nothing has checked the two together yet
      leftAlone();

      const seen = m.seen.length;
      await m.w.review();
      expect(m.seen.slice(seen).map(({ pr }) => pr.head)).toEqual([both]);
      expect(await look(merges)).toBeNull();
      expect(m.asked()).toHaveLength(1);
      expect(m.asked()[0]).toContain(both);
      expect(updates).toHaveLength(1);
      expect(m.state()).toBe("merged");
    },
  );

  it("aren't merged when the check on both fails", async () => {
    await firstMerges();
    await look(merges);
    m.w.github.ci = "red";
    await m.w.review();
    await look(merges);
    expect(m.asked()).toEqual([]);
    expect(m.state()).toBe("awaiting_approval"); // of a fix
  });

  it("clash by the name a file had before too, and on a first PR too big to list", async () => {
    const old = { filename: "new.md", previous_filename: "old.md", status: "renamed" };
    m.github.files = [old];
    first.files = ["old.md"];
    expect(await look(merges)).toMatch(/^PR #105 .* changes old\.md too/);
    first.files = Array.from({ length: 3000 }, (_, i) => `${i}.md`);
    expect(await look(merges)).toMatch(
      /^PR #105 .* changes more files than GitHub lists, so it waits/,
    );
    leftAlone();
  });

  it("don't when the first was closed, or changed other files, or main gained other files", async () => {
    expect(await look(merges)).toMatch(/^PR #105 /);
    first.state = "CLOSED";
    m.github.view.isDraft = true;
    expect(await look(merges)).toBe("it is a draft");
    m.github.view.isDraft = false;
    Object.assign(first, { state: "OPEN", files: ["other.md"] });
    await commit("main", { "other.md": "other\n" });
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 4, "Merged");
      store.setState(FAKE_REPO, 4, "merged", m.now());
    });
    expect(await look(merges)).toBeNull();
    expect(updates).toEqual([]);
    expect(m.state()).toBe("merged");
  });

  it("don't hold up the one opened first", async () => {
    expect(await look(merges)).toMatch(/^PR #105 /);
    first.state = "CLOSED";
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 20, "The later"); // PR #120, never asked about
    });
    expect(await look(merges)).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("are left alone once the setting is off, and say what GitHub said of a refused update", async () => {
    await firstMerges();
    refuse = Object.assign(new Error("Command failed: gh api /secret/path"), {
      stderr: "gh: merge conflict between base and head (HTTP 422)",
    });
    const refused =
      "it has conflicts with the branch it goes into, so its branch isn't up to date yet";
    expect(await look(merges)).toBe(refused);
    expect(updates).toHaveLength(1);

    m.github.before = async (args) => {
      if (args.some((arg) => arg.includes("mergeStateStatus"))) await m.set("off");
    };
    await look(merges);
    expect(updates).toHaveLength(1);
    leftAlone();
  });

  it("ask nothing of the user in the report while iStack sorts it out", async () => {
    await look(merges);
    m.offline(); // the report's own look has no second PR to read, so it tells the last one
    await m.ask("GET", ROUTES.autoMerge);
    expect(await inReport()).toMatchObject({
      not_merged: expect.stringMatching(/^Not merged: PR #105 \(ticket #5\) was opened first/),
      merging: true,
    });
  });
});
