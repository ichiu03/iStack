// Merging by itself (engine/src/conductor/merges.ts): only while the setting is on, only what passed
// everything as GitHub has it right then, and once, whatever dies or times out. Over the engine's HTTP
// routes, a real store and a fake gh (test-support/merge-world.ts).
import { readFile, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  type MergeWorld,
  MINUTE,
  mergeWorld,
  NEEDS_LABEL,
} from "../../test-support/merge-world.ts";
import { answer, hanging, PR, switchReviews, TICKET } from "../../test-support/review-world.ts";
import { ROUTES, type Ticket } from "../src/api.ts";
import { SETTLE_MS } from "../src/conductor/merges.ts";
import type { ReviewInput } from "../src/review/port.ts";
import { withLock } from "../src/settings.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;

afterEach(async () => {
  // Whatever happened, a merge is only ever asked for plainly, and no label is touched.
  const flags = m.github.calls
    .flat()
    .filter((arg) => /^--(admin|auto|(add|remove)-label)$/.test(arg));
  expect(flags).toEqual([]);
  await m.close();
});

/** The ticket reviewed (`ship`), its PR ready, and the setting on. */
async function ready(on = "on") {
  m = await mergeWorld();
  await m.w.review();
  await m.set(on);
  return m.w.github.head;
}

const leftAlone = () => {
  expect(m.asked()).toEqual([]);
  expect(m.state()).toBe("in_review");
};

/** Whether a gh call is the last thing read before a merge: what GitHub says of merging the PR. */
const lastRead = (args: string[]) => args.some((arg) => arg.includes("mergeStateStatus"));

const writeRegistry = async (on: boolean) => {
  const file = m.w.file("agents.yaml");
  await writeFile(file, switchReviews(await readFile(file, "utf8"), on));
};

describe("the setting", FLOW, () => {
  it("is off until a valid `on` is saved, and keeps the file's other lines", async () => {
    m = await mergeWorld();
    const file = m.w.file("settings");
    expect(await m.setting()).toEqual({ auto_merge: "off", held: null });
    await writeFile(file, "voice=on\nauto_merge=yes\n");
    expect((await m.setting()).auto_merge).toBe("off");
    const put = await m.set("on");
    expect(put).toEqual({ status: 200, body: { auto_merge: "on", held: null } });
    expect(await readFile(file, "utf8")).toBe("voice=on\nauto_merge=on\n");

    for (const bad of [{ auto_merge: "yes" }, { auto_merge: true }, {}]) {
      const refused = await m.ask("PUT", ROUTES.autoMerge, bad);
      expect(refused).toEqual({ status: 400, body: { error: "auto_merge must be on, off" } });
    }
    expect((await m.setting()).auto_merge).toBe("on");
  });

  it("says in plain words that it merges nothing while reviews are off or paused", async () => {
    await ready();
    m.w.inStore((store) => store.pauseReviews(FAKE_REPO, "it broke", "2026-12-22"));
    expect((await m.setting()).held).toMatch(/^Automatic reviews are paused, so/);
    await m.merges.poll();
    m.w.inStore((store) => store.resumeReviews(FAKE_REPO));
    await writeRegistry(false);
    expect((await m.setting()).held).toMatch(/^Automatic reviews are off, and/);
    await m.merges.poll();
    await writeFile(m.w.file("agents.yaml"), "review: nonsense\n");
    expect((await m.setting()).held).toMatch(/^Automatic reviews are off, and/);
    await m.merges.poll();
    leftAlone();
  });

  it("goes through the engine's host and JSON checks, as the report's routes do", async () => {
    m = await mergeWorld();
    const status = (method: string, path: string, headers: Record<string, string>) =>
      new Promise<number | undefined>((done, fail) => {
        const options = { host: "127.0.0.1", port: m.port(), method, path, headers };
        const sent = request(options, (res) => done(res.resume().statusCode));
        sent.on("error", fail).end("{}");
      });
    const json = { "content-type": "application/json" };
    const writes = [
      ["PUT", ROUTES.autoMerge],
      ["POST", ROUTES.catchUp],
      ["POST", ROUTES.catchUpSeen],
    ] as const;
    for (const [method, path] of writes) {
      expect(await status(method, path, { ...json, host: "evil.example" })).toBe(403);
      expect(await status(method, path, { "content-type": "text/plain" })).toBe(415);
      expect((await m.ask(method, path, [])).status).toBe(400);
    }
    expect(await status("GET", ROUTES.catchUp, { host: "evil.example" })).toBe(403);
    expect(await m.lastReport()).toBeNull();
  });
});

describe("what it merges", FLOW, () => {
  it("merges a PR that passed everything, by its own loop, once, pinned to its head", async () => {
    const head = await ready("off");
    await m.merges.poll();
    expect(m.asked()).toEqual([]);

    await m.set("on");
    const looping = m.newMerges({ pollMs: 5 });
    looping.start();
    await expect.poll(() => m.state(), { timeout: 10_000 }).toBe("merged");
    await looping.stop();
    m.pass(60 * MINUTE);
    await m.merges.poll();
    await m.w.review();
    const pinned = ["--merge", "--match-head-commit", head, "-R", FAKE_REPO];
    expect(m.asked()).toEqual([["pr", "merge", String(PR), ...pinned]]);
    expect(m.row()).toMatchObject({ state: "merged", head, why: null });
  });

  it("merges nothing GitHub shows unready, says why, and looks again only later", async () => {
    await ready();
    const { github } = m;
    const { view, guard } = github;
    const pr = { ...m.w.github.pr };
    const cases: [string, () => void][] = [
      ["it is a draft", () => Object.assign(github.view, { isDraft: true })],
      ["its branch isn't the one", () => Object.assign(github.view, { isCrossRepository: true })],
      ["its branch isn't the one", () => Object.assign(github.view, { headRefName: "other" })],
      ["it goes into next, not main", () => Object.assign(github.view, { baseRefName: "next" })],
      ["it has conflicts", () => Object.assign(m.w.github.pr, { mergeable: "CONFLICTING" })],
      ["a required check or", () => Object.assign(github.view, { mergeStateStatus: "BLOCKED" })],
      ["a check on it failed", () => Object.assign(github.view, { mergeStateStatus: "UNSTABLE" })],
      ["is behind the one", () => Object.assign(github.view, { mergeStateStatus: "BEHIND" })],
      ["still working out", () => Object.assign(github.view, { mergeStateStatus: "UNKNOWN" })],
      ["still working out", () => Object.assign(github.view, { mergeStateStatus: "NEW_WORD" })],
      ["still working out", () => Object.assign(m.w.github.pr, { mergeable: "UNKNOWN" })],
      ["your tests-approved label", () => Object.assign(github, { guard: NEEDS_LABEL })],
      ["test-guard hasn't passed", () => Object.assign(github.guard, { state: "pending" })],
      ["CI hasn't passed", () => Object.assign(m.w.github, { ci: "red" })],
      ["CI hasn't passed", () => Object.assign(m.w.github, { ci: "pending" })],
      ["it is closed on GitHub", () => Object.assign(m.w.github.pr, { state: "CLOSED" })],
    ];
    for (const [why, change] of cases) {
      github.view = { ...view };
      github.guard = { ...guard };
      Object.assign(m.w.github, { ci: "green" });
      Object.assign(m.w.github.pr, pr);
      change();
      m.pass(5 * MINUTE);
      await m.merges.poll();
      expect(m.row()).toMatchObject({ state: "waiting", why: expect.stringContaining(why) });
      const looks = github.calls.length;
      await m.merges.poll();
      m.pass(MINUTE / 2);
      await m.merges.poll();
      expect(github.calls).toHaveLength(looks);
    }
    leftAlone();

    Object.assign(m.w.github.pr, pr);
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(1);
    expect(m.state()).toBe("merged");
  });

  it("merges nothing without a finished ship review of the PR's very head", async () => {
    const { hang, reviewing } = hanging();
    m = await mergeWorld([hang, answer("ship"), answer("ship")]);
    await m.set("on");
    await m.merges.poll(); // not reviewed
    const running = m.w.reviews.poll();
    await reviewing;
    await m.merges.poll(); // being reviewed
    await running;
    expect(m.github.calls).toEqual([]);

    await m.w.push({ "a.md": "a\n" }); // drops that review
    await m.w.review();
    await m.w.review();
    await m.w.push({ "b.md": "b\n" }); // and moves past this one, before the watch has seen it
    await m.merges.poll();
    expect(m.row()?.why).toBe("no finished review has passed its latest commit");
    await m.w.review();
    await m.merges.poll(); // a new review: no need to wait out the last look
    expect(m.asked()).toHaveLength(1);
    expect(m.asked()[0]).toContain(m.w.github.head);
  });

  it("merges nothing a review asked to fix, nor a PR of a ticket that left review", async () => {
    m = await mergeWorld([answer("fix", ["major"])]);
    await m.w.review();
    await m.set("on");
    await m.merges.poll();
    expect(m.state()).toBe("approved");
    expect(m.github.calls).toEqual([]);
  });
});

/** Replaces the review of the PR's head with one like it, judged against `base`. */
const judgedAgainst = (base: string | null) =>
  m.w.inStore((store) => {
    const had = store.latestReview(FAKE_REPO, TICKET);
    if (!had?.result) throw new Error("not reviewed");
    const { repo, number, head, attempt, pr, adapter, owner_pid, owner_started, started_at } = had;
    const review = { repo, number, head, attempt, pr, adapter, owner_pid, owner_started };
    store.startReview({ ...review, started_at, base }, 0);
    const end = { result: had.result, comment: "", usd: 0, ended_at: started_at };
    store.endReview({ ...review, started_at }, end);
  });

/** Changes something, waits out the last look, and answers why the PR then isn't merged. */
async function whyNot(change: () => unknown) {
  await change();
  m.pass(5 * MINUTE);
  await m.merges.poll();
  leftAlone();
  return m.row()?.why;
}

describe("what the review judged", FLOW, () => {
  const goesInto = (baseRefName: string) => {
    Object.assign(m.w.github.pr, { baseRefName });
    m.github.view.baseRefName = baseRefName;
  };

  it("is only the change to the branch it went into: moved to main, it is reviewed again", async () => {
    const diffs: string[] = [];
    const ship = async ({ pr }: ReviewInput) => {
      diffs.push(await readFile(pr.diff, "utf8"));
      return answer("ship");
    };
    m = await mergeWorld([ship, ship]);
    const parent = await m.w.push({ "unreviewed.md": "x\n" });
    m.w.github.git("update-ref", "refs/heads/parent", parent);
    await m.w.push({ "small.md": "x\n" });
    goesInto("parent");
    await m.w.review();
    expect(diffs[0]).toContain("small.md");
    expect(diffs[0]).not.toContain("unreviewed.md");

    await m.set("on");
    const why = "no finished review has passed it as a change to main";
    expect(await whyNot(() => goesInto("main"))).toBe(why);
    await m.w.review();
    expect(diffs[1]).toContain("unreviewed.md");
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
  });

  it("stops a review of a PR that is moved to another branch, and starts again", async () => {
    const { hang, reviewing } = hanging();
    m = await mergeWorld([hang, answer("ship")]);
    m.w.github.git("update-ref", "refs/heads/parent", "refs/heads/main");
    goesInto("parent");
    const first = m.w.reviews.poll();
    await reviewing;
    await first;
    goesInto("main");
    await m.w.review(); // stops it
    await m.w.review();
    expect(m.seen.map(({ pr }) => pr.baseRef)).toEqual(["parent", "main"]);
    expect(m.w.inStore((store) => store.latestReview(FAKE_REPO, TICKET)?.base)).toBe("main");
  });

  it("is looked at again as it asks for the merge", async () => {
    await ready();
    m.github.before = async (args) => {
      if (lastRead(args)) judgedAgainst("parent");
    };
    await m.merges.poll();
    leftAlone();
  });

  it("is unknown for a review from before it was kept: not merged, nor paid for again", async () => {
    await ready();
    expect(await whyNot(() => judgedAgainst(null))).toMatch(
      /^its review is from before iStack kept/,
    );
    await m.w.review();
    expect(m.seen).toHaveLength(1);
  });
});

describe("what only the user may merge", FLOW, () => {
  it("is a PR that changes what the guard protects without their label, whatever its status", async () => {
    await ready();
    const { github } = m;
    const files = (...list: [string, string, string?][]) => {
      github.files = list.map(([status, filename, previous_filename]) => ({
        ...{ status, filename, previous_filename },
      }));
    };
    const label = (type: string) => {
      const at = `2026-12-2${github.events.length}T00:00:00Z`;
      const name = "tests-approved";
      github.events.push({ event: "labeled", label: { name }, actor: { type }, created_at: at });
      github.view.labels = [{ name }];
    };
    const wants = /only you may approve, so it waits for your tests-approved label$/;
    const cases: [string, string, string?][] = [
      ["added", ".github/workflows/spoof.yml"],
      ["modified", "ci/test-guard.ts"],
      ["modified", "engine/test/a.test.ts"],
      ["changed", "engine/test/a.test.ts"],
      ["removed", "engine/test/a.test.ts"],
      ["renamed", "engine/src/a.ts", "engine/test/a.test.ts"],
    ];
    for (const one of cases) {
      expect(await whyNot(() => files(["modified", "docs/a.md"], one))).toMatch(wants);
    }
    expect(await whyNot(() => label("Bot"))).toMatch(wants); // a workflow's token can add it
    expect((await m.catchUp()).waiting).toMatchObject([
      { for: "label", not_merged: expect.stringMatching(/tests-approved label\.$/) },
    ]);
    label("User");
    expect(await whyNot(() => Object.assign(github.view, { labels: [] }))).toMatch(wants);

    // The last of the cases moves a test to where none is run: more than the label lets through.
    expect(await whyNot(() => label("User"))).toMatch(
      /^it renames engine\/test\/a\.test\.ts, which takes a fresh/,
    );
    files(["modified", "docs/a.md"], ["modified", "engine/test/a.test.ts"]);
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
  });

  it("isn't one that only adds tests; one with more files than GitHub lists is", async () => {
    await ready();
    const many = Array.from({ length: 3000 }, (_, i) => ({ status: "added", filename: `${i}.md` }));
    const why = await whyNot(() => Object.assign(m.github, { files: many }));
    expect(why).toMatch(/^it changes more files than GitHub lists/);
    m.github.files = [{ status: "added", filename: "engine/test/new.test.ts" }];
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
  });

  it("is a high-risk ticket's, or one of no known risk, and the report says so", async () => {
    await ready();
    const { issue } = m.w.github;
    const others = issue.labels.filter((label) => !label.startsWith("risk:"));
    const risk = (...labels: string[]) => {
      issue.labels = [...others, ...labels];
    };
    const high = "it is high risk, so it waits for you";
    expect(await whyNot(() => risk("risk:high"))).toBe(high);
    expect((await m.catchUp()).waiting).toMatchObject([
      { for: "check", not_merged: `Not merged: ${high}.` },
    ]);
    expect(await whyNot(() => risk())).toMatch(/^its ticket has no risk label/);
    risk("risk:medium");
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
  });

  it("is a ticket's that was closed on GitHub, or lost its label, synced or not", async () => {
    await ready();
    const { issue } = m.w.github;
    const { labels } = issue;
    const closed = "its ticket was closed on GitHub";
    expect(await whyNot(() => Object.assign(issue, { state: "CLOSED" }))).toBe(closed);
    const bare = () => Object.assign(issue, { state: "OPEN", labels: ["risk:low"] });
    expect(await whyNot(bare)).toMatch(/no longer has the status:triage label/);

    Object.assign(issue, { state: "CLOSED", labels });
    await m.w.post(ROUTES.conductorSync);
    const calls = m.github.calls.length;
    await whyNot(() => {});
    expect(m.github.calls).toHaveLength(calls); // the store says so: nothing is asked
    issue.state = "OPEN";
    expect((await m.catchUp()).waiting).toMatchObject([{ not_merged: `Not merged: ${closed}.` }]);
    await m.w.post(ROUTES.conductorSync);

    // Synced as closed while it was being looked at.
    m.github.before = async (args) => {
      if (!lastRead(args)) return;
      m.w.inStore((store) => {
        const { state, created_at, updated_at, ...facts } = store.ticket(
          FAKE_REPO,
          TICKET,
        ) as Ticket;
        store.upsert({ ...facts, github: "closed" }, m.now());
      });
    };
    m.pass(5 * MINUTE);
    await m.merges.poll();
    leftAlone();
  });
});

describe("turning it off", FLOW, () => {
  it("stops a merge that was about to start", async () => {
    await ready();
    m.github.before = async (args) => {
      if (lastRead(args)) await m.set("off");
    };
    await m.merges.poll();
    expect(m.asked()).toEqual([]);
    m.github.before = async () => {};
    m.pass(60 * MINUTE);
    await m.merges.poll();
    leftAlone();
  });

  it("waits for a write of it that has begun, and then doesn't merge", async () => {
    await ready();
    const file = m.w.file("settings");
    let written = Promise.resolve();
    m.github.before = async (args) => {
      if (!lastRead(args)) return;
      await new Promise<void>((held) => {
        written = withLock(file, async () => {
          held();
          // Long enough for a merge that doesn't wait to be asked for; one that does never is.
          await vi.waitUntil(() => m.asked().length, { timeout: 300 }).catch(() => {});
          await writeFile(file, "auto_merge=off\n");
        });
      });
    };
    await m.merges.poll();
    await written;
    leftAlone();
  });

  it("stops the engine's too, once it is stopping", async () => {
    await ready();
    m.github.before = async (args) => {
      if (lastRead(args)) void m.merges.stop();
    };
    await m.merges.poll();
    expect(m.asked()).toEqual([]);
  });
});

describe("once, whatever happens", FLOW, () => {
  it("two engines on one store ask GitHub once", async () => {
    await ready();
    const merge = m.github.merge;
    const polls: Promise<void>[] = [];
    let both = 0;
    let go = () => {};
    const ready2 = new Promise<void>((done) => {
      go = done;
    });
    // Both have read everything before either goes on.
    m.github.before = async (args) => {
      if (!lastRead(args) || both === 2) return;
      both += 1;
      if (both === 2) go();
      await ready2;
    };
    m.github.merge = async (head) => {
      await m.newMerges().poll(); // a third look, while GitHub is at it
      m.pass(MINUTE);
      await m.newMerges().poll(); // and one when it has been at it for a while
      if (m.asked().length === 1) await Promise.race(polls); // the other engine is done before it is
      await merge(head);
    };
    polls.push(m.merges.poll(), m.newMerges().poll());
    await Promise.all(polls);
    expect(both).toBe(2);
    expect(m.asked()).toHaveLength(1);
    expect(m.state()).toBe("merged");
  });

  it("an engine that died between the merge and its record is settled by the next, unasked", async () => {
    await ready();
    const merge = m.github.merge;
    const merged = new Promise<void>((done) => {
      m.github.merge = async (head) => {
        await merge(head);
        done();
        await new Promise(() => {}); // the engine never hears of it
      };
    });
    void m.newMerges().poll();
    await merged;
    expect(m.row()).toMatchObject({ state: "merging" });
    expect(m.state()).toBe("in_review");

    await m.set("off"); // settling asks for nothing, so it needs no setting
    m.pass(MINUTE);
    await m.newMerges().poll();
    expect(m.row()).toMatchObject({ state: "merged" });
    expect(m.state()).toBe("merged");
    expect(m.asked()).toHaveLength(1);
  });

  it("a timeout after GitHub took it is a merge, not another try", async () => {
    await ready();
    const merge = m.github.merge;
    m.github.merge = async (head) => {
      await merge(head);
      m.github.before = async () => {
        throw new Error("dial tcp: no route to host"); // nor can it be reached right after
      };
      throw Object.assign(new Error("Command failed: gh pr merge"), { killed: true });
    };
    await m.merges.poll();
    expect(m.row()).toMatchObject({ state: "merging", why: "GitHub didn't answer in time" });
    await m.merges.poll();
    m.github.before = async () => {};
    m.pass(MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
    expect(m.asked()).toHaveLength(1);
  });

  it("asks again after a timeout only when GitHub still shows it open well past gh's limit", async () => {
    await ready();
    const merge = m.github.merge;
    m.github.merge = async () => {
      throw Object.assign(new Error("Command failed: gh pr merge"), { killed: true });
    };
    await m.merges.poll();
    m.pass(MINUTE);
    await m.merges.poll();
    expect(m.row()?.state).toBe("merging");
    m.pass(SETTLE_MS);
    await m.merges.poll();
    expect(m.row()).toMatchObject({ state: "waiting", why: "GitHub didn't answer in time" });
    expect(m.asked()).toHaveLength(1);
    m.github.merge = merge;
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(2);
    expect(m.state()).toBe("merged");
  });

  it("keeps a refusal in plain words, and waits longer after each", async () => {
    await ready();
    m.github.merge = async () => {
      const stderr =
        "X Pull request #107 is not mergeable: the base branch policy prohibits the merge.";
      throw Object.assign(new Error(`Command failed: gh pr merge\n${stderr}`), { code: 1, stderr });
    };
    await m.merges.poll();
    const why = "GitHub's rules for the branch don't allow it yet";
    expect(m.row()).toMatchObject({ state: "waiting", why, tries: 1 });
    m.pass(4 * MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(1);
    m.pass(MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(2);
    m.pass(9 * MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(2);
    m.pass(MINUTE);
    await m.merges.poll();
    expect(m.asked()).toHaveLength(3);
    expect(m.state()).toBe("in_review");
  });

  it("credits the user with their own merge, made long after one GitHub never took", async () => {
    await ready();
    m.github.merge = async () => {
      m.offline();
      throw Object.assign(new Error("Command failed: gh pr merge"), { killed: true });
    };
    await m.merges.poll();
    m.pass(60 * MINUTE);
    await m.merges.poll();
    expect(m.row()?.state).toBe("merging");

    m.w.github.merge(); // from their phone
    m.online();
    await m.w.review(); // the review watch sees it first
    const early = await m.catchUp();
    expect(early).toMatchObject({ merged: [], shipped: [{ number: TICKET }] });
    m.pass(MINUTE);
    await m.merges.poll();
    expect(m.row()).toBeUndefined();
    expect(m.state()).toBe("merged");
    expect(await m.catchUp()).toMatchObject({ merged: [], shipped: [{ number: TICKET }] });
  });

  it("leaves one the user merged at a later commit to the review watch, as the user's", async () => {
    await ready();
    m.github.merge = async () => {
      await m.w.push({ "late.md": "late\n" });
      m.w.github.merge();
      throw new Error("Head branch was modified. Review and try the merge again.");
    };
    await m.merges.poll();
    expect(m.row()).toBeUndefined();
    await m.w.review();
    expect(m.state()).toBe("merged");
    expect(m.row()).toBeUndefined();
  });
});
