// Contested tickets, whose check goes to the whole group of fresh agents: what counts as a dispute of what
// a check found, that none is lost on its way or needs a commit, and that code an agent failed is never one
// agent's to pass as it is.
import { afterEach, describe, expect, it } from "vitest";
import { type GroupWorld, groupWorld, PLAIN, RISKY } from "../../test-support/group-world.ts";
import { answer, fixClaude, PR, PR_BODY } from "../../test-support/review-world.ts";
import { disputes } from "../src/conductor/disputes.ts";
import { groupPassed } from "../src/conductor/group.ts";
import { readiness } from "../src/conductor/merges.ts";
import { openStore, type TicketStore } from "../src/conductor/store.ts";

const FLOW = { timeout: 60_000 };
const ship = answer("ship");
const fail = answer("fix", ["major"]);
const DISPUTED = `${PR_BODY}\n**Disputed:** Problem 1. The page never said that.\n`;

let g: GroupWorld;
afterEach(() => g?.close());

const read = <T>(work: (store: TicketStore) => T) => g.w.inStore(work);
const contested = () => read((store) => store.contested(g.w.key.repo, g.w.key.number));
const failedTries = () => read((store) => store.failedTries(g.w.key.repo, g.w.key.number));
const passed = () =>
  read((store) => groupPassed(store, g.w.key, { pr: PR, head: g.w.github.head }));
/** A commit of iStack's own on the pull request, seen by a look at it. */
async function pushed(files: Record<string, string> = {}) {
  const head = await g.w.push(files);
  read((store) => store.keepOwnCommit(g.w.key, head, null));
  await g.w.reviews.poll();
  return head;
}

describe("a dispute", FLOW, () => {
  it.each([
    ["under a heading", "### Disputed\n\nIt never said that."],
    ["under a heading, by finding", "## Disputed\n### Finding 1\nIt never said that."],
    ["after a dash", "**Disputed** - it never said that"],
    ["after a long dash", "**Disputed** — it never said that"],
    ["with which finding", "**Disputed (finding 1):** it never said that"],
    ["with a box", "- [ ] **Disputed:** it never said that"],
    ["in the brief's own marks", "`**Disputed:**` it never said that"],
    ["in a table's first cell", "| **Disputed:** | it never said that |"],
    ["in a table's later cell", "| 1 | Disputed | it never said that |"],
    ["that begins with a finding's number", "**Disputed:** #1 isn't a bug"],
    ["that begins with no", "**Disputed:** no bug here"],
    ["that begins with none", "**Disputed:** None of these are problems"],
    ["beside a comment", "**Disputed:** <!-- why --> it never said that"],
    ["with no colon", "**Disputed** it never said that"],
  ])("counts %s", (_, line) => {
    expect(disputes(`${PR_BODY}\n${line}\n`)).toBe(true);
  });

  it.each([
    ["none, all fixed", "**Disputed:** None, all fixed."],
    ["none in italics", "**Disputed:** *None*"],
    ["none of them", "**Disputed:** none of them"],
    ["no problems left", "**Disputed:** no problems left"],
    ["a dash", "**Disputed:** -"],
    ["nothing before another line", "**Disputed:**\n**Fixed:** the page says it now"],
    ["nothing before the next heading", "### Disputed\n\n### Fixed\nThe page says it now."],
    ["a line in a comment", "<!-- **Disputed:** why you think so -->"],
    ["a line in a long comment", "<!--\n**Disputed:** why you think so\n-->"],
    ["a table's none", "| **Disputed** | none |"],
  ])("isn't %s", (_, line) => {
    expect(disputes(`${PR_BODY}\n${line}\n`)).toBe(false);
  });

  it("is kept when CI is red on its commit and the next fix writes the description anew", async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN);
    await g.review();
    g.w.github.pr.body = DISPUTED;
    g.w.github.ci = "red";
    await pushed({ "fixed.md": "Fixed.\n" });
    await g.review();
    expect(g.last()).toMatchObject({ verdict: "fix", adapter: "ci" });
    g.w.github.pr.body = PR_BODY;
    g.w.github.ci = "green";
    await pushed({ "ci.md": "Fixed too.\n" });
    await g.review();
    expect(g.seen).toHaveLength(4);
  });

  it("is kept when the fix is pushed and its description can't be", async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN, { realFixes: true });
    await g.review();
    await fixClaude(g.w, DISPUTED);
    g.w.github.fail = (args) => {
      if (args[0] === "pr" && args[1] === "edit") throw new Error("HTTP 502");
    };
    await g.w.run();
    expect(g.w.github.git("show", "--name-only", "--format=", g.w.github.head)).toBe("fix.md");
    expect(g.w.github.pr.body).toBe(PR_BODY);
    await g.review();
    expect(g.seen).toHaveLength(4);
  });
});

describe("a fix run that hands in a dispute and no commit", FLOW, () => {
  /** Its pull request failed by the first of `answers`, then a run that makes `made` and writes `body`. */
  async function ran(answers: unknown[], body = DISPUTED, made: "nothing" | "a file" = "nothing") {
    g = await groupWorld(answers, PLAIN, { realFixes: true });
    await g.review();
    return again(body, made);
  }
  async function again(body = DISPUTED, made: "nothing" | "a file" = "nothing") {
    await fixClaude(g.w, body, false, made);
    await g.w.run();
    return g.w.ticket();
  }

  it("has the same commit checked again, by the group, and is no failed try", async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN, { realFixes: true });
    await g.review();
    const head = g.w.github.head;
    expect(failedTries()).toBe(1);
    const { state, attempts } = await again();
    expect(state).toBe("in_review");
    expect(attempts.at(-1)).toMatchObject({ outcome: "pr", pr: PR });
    expect(g.w.github.pr.body.trim()).toBe(DISPUTED.trim());
    expect([failedTries(), g.w.github.head]).toEqual([0, head]);
    await g.review();
    await g.review();
    expect(g.seen).toHaveLength(4);
    expect(passed()).toBe(true);
  });

  it("goes to the user once the group failed that same code, and is asked no more", async () => {
    await ran([fail, fail, ship, ship]);
    await g.review();
    expect(g.last()?.verdict).toBe("fix");
    const { state, route } = await again();
    expect(state).toBe("needs_user");
    expect(route?.reason).toContain("so you decide");
    await g.review();
    expect(g.seen).toHaveLength(4);
  });

  it("goes to the user when it was CI that failed, which would only fail again", async () => {
    g = await groupWorld([], PLAIN, { realFixes: true });
    g.w.github.ci = "red";
    await g.review();
    expect((await again()).state).toBe("needs_user");
  });

  it.each([
    ["disputes nothing", PR_BODY, "nothing"],
    ["left what it made uncommitted", DISPUTED, "a file"],
  ] as const)("is still a failed try when it %s", async (_, body, made) => {
    const { attempts } = await ran([fail], body, made);
    expect(attempts.at(-1)).toMatchObject({ outcome: "failed", pr: null });
    expect(attempts.at(-1)?.reason).toContain("committed nothing");
    expect(g.w.github.pr.body).toBe(PR_BODY);
  });

  it("doesn't make someone else's commit iStack's own", async () => {
    g = await groupWorld([ship, fail], PLAIN, { realFixes: true });
    await g.review();
    const theirs = await g.w.push({ "theirs.md": "Theirs.\n" });
    await g.review();
    await g.review();
    await again();
    expect(contested()).not.toBeNull();
    expect(read((store) => store.isOwnCommit(g.w.key, theirs))).toBe(false);
  });
});

describe("code a fresh agent failed", FLOW, () => {
  /** Failed by one, then what `then` makes of it, and who was asked. */
  async function failedThen(then: (failed: string) => Promise<unknown>) {
    g = await groupWorld([fail, ship, ship, ship, ship], PLAIN);
    await g.review();
    await then(g.w.github.head);
    await g.review();
    return g.seen.length;
  }

  it("is the group's to check again under an empty commit", async () => {
    expect(await failedThen(() => pushed())).toBe(4);
    expect(g.last()?.result?.group?.why).toContain("asked again");
  });

  it("is so when a change made since is taken back", async () => {
    g = await groupWorld([fail, fail, ship, ship, ship], PLAIN);
    await g.review();
    const failed = g.w.github.head;
    await pushed({ "a.md": "A change.\n" });
    await g.review();
    g.since.set(failed, { status: "ahead", files: [] });
    await pushed({ "a.md": "" });
    await g.review();
    expect(g.seen).toHaveLength(5);
  });

  it.each([
    ["GitHub can't say what changed", null],
    ["its commits were replaced", { status: "diverged", files: [{ filename: "a.md" }] }],
  ])("is so when %s", async (_, said) => {
    const asked = await failedThen(async (failed) => {
      g.since.set(failed, said);
      await pushed({ "a.md": "A change.\n" });
    });
    expect(asked).toBe(4);
  });

  it("is one agent's once something in it changed", async () => {
    expect(await failedThen(() => pushed({ "a.md": "A change.\n" }))).toBe(2);
    expect(contested()).toBeNull();
  });

  it("is the whole group's when it was the one that looked at a small fix that failed it", async () => {
    g = await groupWorld([ship, fail, ship, fail, ship, ship, ship], RISKY);
    const small = { filename: "a.ts", status: "modified", changes: 2, patch: "@@ -1 +1 @@" };
    g.since.set(g.w.github.head, { status: "ahead", files: [small] });
    await g.fixed();
    await g.review();
    expect(g.seen).toHaveLength(4);
    await pushed();
    await g.review();
    expect(g.seen).toHaveLength(7);
    expect(passed()).toBe(true);
  });
});

describe("merging by itself", FLOW, () => {
  const why = async () => {
    const store = openStore(g.w.file("conductor.db"));
    try {
      return (await readiness(store, g.gh, g.w.key, PR)).why;
    } finally {
      store.close();
    }
  };

  it("waits while one agent's pass is all a contested ticket has, and not for the group's", async () => {
    g = await groupWorld([ship, ship, ship, ship], PLAIN);
    await g.review();
    expect(await why()).toBeNull();
    g.w.github.pr.body = DISPUTED; // before the next look at it
    expect(await why()).toContain("in dispute");
    g.w.github.pr.body = PR_BODY;
    read((store) => store.contest(g.w.key, "a check failed it"));
    expect(await why()).toContain("in dispute");
    g.w.github.pr.body = DISPUTED;
    for (const _ of [1, 2, 3]) await g.review();
    expect(g.seen).toHaveLength(4);
    expect(await why()).toBeNull();
  });
});
