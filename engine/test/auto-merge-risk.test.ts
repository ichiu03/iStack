// What a finished change's own files do to merging by itself: they raise its risk, show it can't be
// undone, or clash with another open PR. Over a real store, git and the engine's routes, with a fake gh
// (test-support/merge-world.ts), whose second PR, #105 of ticket #5, was opened first.
import { execFileSync } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { seededReview, seedInReview } from "../../test-support/review-seed.ts";
import { answer, BRANCH, PR, TICKET } from "../../test-support/review-world.ts";
import type { CatchUpReady, CatchUpWaiting } from "../src/api.ts";
import { Merges, readiness } from "../src/conductor/merges.ts";
import { openStore } from "../src/conductor/store.ts";
import type { ReviewResult } from "../src/review/result.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
beforeEach(async () => {
  m = await mergeWorld([answer("ship"), safely(), answer("ship")]);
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
/** The same, while there is nothing for the user to do about it. */
const readyInReport = async (): Promise<CatchUpReady | undefined> =>
  (await m.catchUp()).ready.find((one) => one.number === TICKET);

const relabel = (risk: string) => {
  const { issue } = m.w.github;
  issue.labels = issue.labels.map((one) => (one.startsWith("risk:") ? `risk:${risk}` : one));
};

const WORKFLOW = ".github/workflows/new.yml";
/** The user's label, so that only the risk can hold a locked file back. */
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
    expect(await inReport()).toMatchObject({ not_merged: `Not merged: ${why}.` });

    // Nor does the report leave it out while the user merges by hand.
    await m.set("off");
    expect((await inReport())?.not_merged).toMatch(
      /^Merging by itself is off, .*Look closely: it changes \.github\/workflows\/new\.yml, which is high/,
    );
  });

  it("let a low ticket's PR through as medium, and the report says it was raised", async () => {
    await ready();
    approveTests();
    m.github.files = [{ filename: "AGENTS.md", status: "modified" }];
    expect(await look()).toMatch(/what makes it safe, so iStack checks it again as that$/);
    leftAlone();
    await m.w.review();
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

  it.each([
    // PR #39's words, and #118's place for them.
    "Door: two-way for the code (revert), one-way only for the store version above. Blast radius: x",
    "Low by the rules. **Door:** one-way: it drops the old rows. **Blast radius:** the store.",
    "**Door:** irreversible",
  ])("waits however its PR says it: %s", async (line) => {
    await ready();
    m.w.github.pr.body += `\n## Risk and rollback\n${line}\n`;
    expect(await look()).toBe(says("its pull request says so"));
    leftAlone();
  });

  it("waits by the ticket the user approved, though the line is gone before the first look", async () => {
    const body = m.w.github.issue.body ?? "";
    m.w.inStore((store) => {
      store.setBody(FAKE_REPO, TICKET, `${body}\n**Door:** one-way: it drops the old rows\n`);
      store.approveBody(FAKE_REPO, TICKET);
    });
    await ready();
    m.w.inStore((store) => store.setBody(FAKE_REPO, TICKET, body));
    expect(m.w.github.issue.body).not.toContain("Door");
    expect(await look()).toBe(says("its ticket says so"));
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

describe("what always asks the user", FLOW, () => {
  /** The PR as any switch that settles PRs by itself has to ask about it. */
  async function asks() {
    const store = openStore(m.w.file("conductor.db"));
    const key = { repo: FAKE_REPO, number: TICKET };
    return readiness(store, m.gh, key, PR).finally(() => store.close());
  }
  const script = (line: string) => [
    { filename: "a.sh", status: "added", changes: 1, patch: `@@ -0,0 +1 @@\n+${line}` },
  ];
  const final = (act: string) => `it can't be undone (a.sh ${act}), so it waits for you`;

  it.each<[string, () => unknown, string]>([
    [
      "deleting data",
      () => Object.assign(m.github, { files: script("dropdb app") }),
      final("deletes data"),
    ],
    [
      "a deploy",
      () => Object.assign(m.github, { files: script("npm run deploy") }),
      final("deploys or publishes"),
    ],
    [
      "force-pushing a shared branch",
      () => Object.assign(m.github, { files: script("git push origin +main") }),
      final("force-pushes"),
    ],
    [
      "a message to other people",
      () => Object.assign(m.github, { files: script("gh pr review 7 --comment") }),
      final("messages other people"),
    ],
    [
      "a change to an existing test",
      () => m.wantLabel(),
      "the test-change guard asks for your yes, so it waits for your tests-approved label",
    ],
    [
      "a change GitHub doesn't show",
      () =>
        Object.assign(m.github, { files: [{ filename: "bin/tool", status: "added", changes: 0 }] }),
      "GitHub doesn't show what it changes in bin/tool, and iStack can't tell whether it can be undone, so it waits for you",
    ],
  ])("%s waits at every risk, by a reason no switch passes over", async (_, change, why) => {
    await ready();
    change();
    for (const level of ["low", "medium", "high"]) {
      relabel(level);
      expect(await asks()).toMatchObject({ always: why, why });
      expect(await look()).toBe(why);
      leftAlone();
    }
  });

  it("is apart from risk, which a switch may pass over", async () => {
    await ready();
    relabel("high");
    expect(await asks()).toMatchObject({
      always: null,
      why: "it is high risk, so it waits for you",
    });
  });

  it("is still said when something else holds the PR back first", async () => {
    await ready();
    m.wantLabel();
    m.github.view.isDraft = true;
    expect(await asks()).toMatchObject({
      why: "it is a draft",
      always: "the test-change guard asks for your yes, so it waits for your tests-approved label",
    });
  });
});

describe("two open PRs that changed the same file", FLOW, () => {
  /** PR #105, opened first, by ticket #5's run. */
  const first = { state: "OPEN", files: ["shared.md"] };
  let updates: string[][];
  let refuse: Error | null;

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

  const update = async (args: string[]) => {
    updates.push(args);
    if (refuse) throw refuse;
    m.w.github.update();
    return {};
  };
  /** What GitHub answers about the other PR, and to an update of this one. */
  const ANSWERS: [RegExp, (args: string[]) => unknown][] = [
    [/^pr view 105 /, () => ({ state: first.state })],
    [
      /\/pulls\/105\/files/,
      () => [first.files.map((filename) => ({ filename, status: "modified" }))],
    ],
    [/\/pulls\/107\/update-branch /, update],
  ];
  const answers = async (args: string[]) =>
    ANSWERS.find(([pattern]) => pattern.test(args.join(" ")))?.[1](args);

  beforeEach(async () => {
    Object.assign(first, { state: "OPEN", files: ["shared.md"] });
    updates = [];
    refuse = null;
    m.github.answer = answers;
    await commit("main", { "shared.md": lines({}) });
    await commit(BRANCH, { "shared.md": lines({ 20: "ours" }) });
    // The run's own work, as if it had pushed it.
    m.w.inStore((store) => store.keepOwnCommit(m.w.key, m.w.github.head, 1));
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
      expect(await look()).toBe(why);
      expect(await look()).toBe(why);
      leftAlone();
      expect((await onBoard())?.run?.merge_wait).toBe(why);

      await firstMerges(known);
      expect(await look()).toBe(
        "since it was checked, main gained changes to shared.md too, so iStack updates its branch and checks it again",
      );
      const path = `repos/${FAKE_REPO}/pulls/${PR}/update-branch`;
      expect(updates).toEqual([
        ["api", "--method", "PUT", path, "-f", `expected_head_sha=${head}`],
      ]);
      const both = m.w.github.head;
      expect(both).not.toBe(head);
      await look(); // nothing has checked the two together yet
      leftAlone();

      const seen = m.seen.length;
      await m.w.review();
      expect(m.seen.slice(seen).map(({ pr }) => pr.head)).toEqual([both]);
      expect(await look()).toBeNull();
      expect(m.asked()).toHaveLength(1);
      expect(m.asked()[0]).toContain(both);
      expect(updates).toHaveLength(1);
      expect(m.state()).toBe("merged");
    },
  );

  it("are checked again on what the user merged by hand, which no ticket here knows of", async () => {
    first.state = "CLOSED";
    m.github.view.isDraft = true;
    expect(await look()).toBe("it is a draft");
    m.github.view.isDraft = false;
    await commit("main", { "shared.md": lines({ 1: "by hand" }) });
    expect(await look()).toMatch(/^since it was checked, main gained changes to shared\.md too/);
    expect(updates).toHaveLength(1);
    leftAlone();
  });

  it("aren't merged when the check on both fails", async () => {
    await firstMerges();
    await look();
    m.w.github.ci = "red";
    await m.w.review();
    await look();
    expect(m.asked()).toEqual([]);
    expect(m.state()).toBe("approved"); // of a fix: what clashed came in as iStack asked, by itself
    const { again } = (await onBoard()) ?? {};
    expect(again).toMatchObject({
      try: 1,
      why: expect.stringMatching(/^Its work had passed, then/),
    });
  });

  it("clash by the name a file had before too, and on a first PR too big to list", async () => {
    const old = { filename: "new.md", previous_filename: "old.md", status: "renamed" };
    m.github.files = [old];
    first.files = ["old.md"];
    expect(await look()).toMatch(/^PR #105 .* changes old\.md too/);
    first.files = Array.from({ length: 3000 }, (_, i) => `${i}.md`);
    expect(await look()).toMatch(/^PR #105 .* changes more files than GitHub lists, so it waits/);
    leftAlone();
  });

  it("don't when the first was closed, or changed other files, but are checked on what main gained", async () => {
    expect(await look()).toMatch(/^PR #105 /);
    first.state = "CLOSED";
    m.github.view.isDraft = true;
    expect(await look()).toBe("it is a draft");
    m.github.view.isDraft = false;
    Object.assign(first, { state: "OPEN", files: ["other.md"] });
    await commit("main", { "other.md": "other\n" });
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 4, "Merged");
      store.setState(FAKE_REPO, 4, "merged", m.now());
    });
    expect(await look()).toBe(
      "since it was checked, main gained changes to other.md, so iStack updates its branch and checks it again",
    );
    expect(updates).toHaveLength(1);
    await m.w.review();
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("don't hold up the one opened first", async () => {
    expect(await look()).toMatch(/^PR #105 /);
    first.state = "CLOSED";
    m.w.inStore((store) => {
      seedInReview(store, FAKE_REPO, m.w.dir, 20, "The later"); // PR #120, never asked about
    });
    expect(await look()).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("are left alone once the setting is off, and say what GitHub said of a refused update", async () => {
    await firstMerges();
    refuse = Object.assign(new Error("Command failed: gh api /secret/path"), {
      stderr: "gh: merge conflict between base and head (HTTP 422)",
    });
    const refused =
      "it has conflicts with the branch it goes into, so its branch isn't up to date yet";
    expect(await look()).toBe(refused);
    expect(updates).toHaveLength(1);

    m.github.before = async (args) => {
      if (args.some((arg) => arg.includes("mergeStateStatus"))) await m.set("off");
    };
    await look();
    expect(updates).toHaveLength(1);
    leftAlone();
  });

  it("ask nothing of the user in the report while iStack sorts it out", async () => {
    await look();
    const waits = {
      next: expect.stringMatching(/^Not merged: PR #105 \(ticket #5\) was opened first/),
    };
    expect(await readyInReport()).toMatchObject(waits);
    expect(await inReport()).toBeUndefined();
    m.offline(); // by the last look, then
    expect(await readyInReport()).toMatchObject(waits);
    expect(await inReport()).toBeUndefined();
  });

  it("tell the user what to do first while merging is off, as iStack then does none of it", async () => {
    await look();
    await m.set("off");
    const pick = "Don't merge it yet.";
    // Nobody has reviewed that one, so it isn't one to merge.
    expect((await inReport())?.recommended).toEqual({
      pick,
      why: "PR #105 (ticket #5) was opened first and changes shared.md too. #105 goes first, once it is ready.",
    });
    await firstMerges();
    expect((await inReport())?.recommended).toEqual({
      pick,
      why: expect.stringMatching(
        /^Since it was checked, main gained changes to shared\.md too\. Update its branch on GitHub/,
      ),
    });
  });

  it("name the first as the one to merge only when it is, and never one that can't be undone", async () => {
    await look();
    await m.set("off");
    // GitHub shows of ticket #5 and its PR what it shows of #7 and its own, but for these.
    const about = m.github.answer;
    const own = { headRefName: "istack/5/claude-code/1", isDraft: false };
    let more = "";
    m.github.answer = async (args) => {
      const asked = args.join(" ");
      if (!/^(?:pr view 105|issue view 5) |\/issues\/105\//.test(asked)) return about(args);
      const seven = args.map((one) => one.replace(/^5$/, "7").replace(/\b105\b/, "107"));
      const said = JSON.parse(await m.gh(seven));
      if (Array.isArray(said)) return said;
      return { ...said, ...("isDraft" in said && own), body: `${said.body ?? ""}${more}` };
    };
    m.w.inStore((store) => {
      const claim = seededReview(FAKE_REPO, 5, m.w.github.head);
      const result = store.latestReview(FAKE_REPO, TICKET)?.result as ReviewResult;
      store.startReview({ ...claim, base: "main" }, 0);
      store.endReview(claim, { result, comment: "posted", usd: 1, ended_at: claim.started_at });
    });
    const picks = async () => {
      const { waiting } = await m.catchUp();
      return [5, TICKET].map((of) => waiting.find((one) => one.number === of)?.recommended);
    };
    expect(await picks()).toEqual([
      expect.objectContaining({ pick: "Merge it." }),
      expect.objectContaining({ why: expect.stringMatching(/ Merge that one first\.$/) }),
    ]);
    const later = expect.objectContaining({
      why: expect.stringMatching(/ #105 goes first, once it is ready\.$/),
    });
    own.isDraft = true;
    expect(await picks()).toEqual([expect.objectContaining({ why: "It is a draft." }), later]);
    own.isDraft = false;
    more = "\n**Door:** one-way\n";
    expect(await picks()).toEqual([expect.objectContaining({ pick: null }), later]);
  });

  it("say who merges it after that, with the label it needs first", async () => {
    relabel("high");
    await look();
    const after = async () => /After that .*/.exec((await readyInReport())?.next ?? "")?.[0];
    expect(await after()).toBe("After that it waits for you to merge it.");
    m.wantLabel();
    await look();
    expect(await after()).toBe(
      "After that it needs your tests-approved label, then waits for you to merge it.",
    );
  });

  it.each([
    ["off", () => m.set("off")],
    ["held", async () => m.w.inStore((store) => store.pauseReviews(FAKE_REPO, "it broke", ""))],
  ])("leave the user's label to the user while merging is %s", async (_, stop) => {
    m.wantLabel();
    expect(await look()).toMatch(/^PR #105 /);
    expect([await inReport(), (await readyInReport())?.number]).toEqual([undefined, TICKET]);
    expect((await readyInReport())?.next).toMatch(
      /After that it needs your tests-approved label\.$/,
    );
    await stop();
    const waits = {
      for: "label",
      not_merged:
        "Not merged: the test-change guard asks for your yes, so it waits for your tests-approved label.",
    };
    expect(await inReport()).toMatchObject(waits);
    await firstMerges(); // and nothing updates its branch now
    expect(await inReport()).toMatchObject(waits);
    expect(updates).toEqual([]);
    m.offline(); // by the last look, then, which was at the clash
    expect([(await inReport())?.number, await readyInReport()]).toEqual([TICKET, undefined]);
  });
});
