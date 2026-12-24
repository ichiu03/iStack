// What becomes of a ticket's conversation when things go wrong: an engine that dies in a run that goes on
// with one, a last look, another agent, a copy that can't be kept or deleted, and commits of others.
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import {
  approvedWorld,
  asLeftByADeadEngine,
  filesUnder,
  type OneOwnerWorld,
  sqlOn,
} from "../../test-support/one-owner-world.ts";
import { answer, PR } from "../../test-support/review-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { againView } from "../src/conductor/last-try.ts";
import { routingInput } from "../src/conductor/route.ts";
import { applyVerdict } from "../src/conductor/verdict.ts";
import type { ReviewResult } from "../src/review/result.ts";

let w: OneOwnerWorld;
const start = async (...plan: Act[]) => {
  w = await approvedWorld(...plan);
};
afterEach(() => w.close());

const sql = (text: string) => sqlOn(w.file("conductor.db"), text);
const kept = () => w.conversations()[0] as string;
const lastCall = async () => (await w.calls()).at(-1);
/** Starts the next run and waits until it has spent something. */
async function working() {
  w.pass(60_000);
  await w.starts.poll();
  await vi.waitFor(() => expect(w.attempts().at(-1)?.usd).toBeGreaterThan(0), { timeout: 20_000 });
}
async function stopped() {
  await w.runner.stopRun(KEY);
  await w.starts.idle();
  await w.runner.idle();
}

describe("a run that goes on with a conversation", { timeout: 60_000 }, () => {
  it.each(["while it worked", "as it was ending"])(
    "costs only itself when its engine died %s",
    async (when) => {
      await start("nothing", "hangs");
      await w.go();
      const [earlier, text] = [kept(), readFileSync(kept())];
      await working();
      await stopped();
      const [one, two] = w.ledger();
      expect(two.tokens).toEqual(one.tokens);
      // As a dead engine left it: open, its ledger row not written, its conversation kept or not yet.
      writeFileSync(w.file("ledger.jsonl"), `${JSON.stringify(one)}\n`);
      if (when === "while it worked") {
        rmSync(kept());
        writeFileSync(earlier, text);
      }
      asLeftByADeadEngine(w.file("conductor.db"), 2);
      expect(await w.newEngine().runner.recover()).toBe(1);
      expect(w.attempts()[1]).toMatchObject({ outcome: "orphaned" });
      expect(w.attempts()[1]?.usd).toBeCloseTo(one.usd, 6);
      expect(w.ledger()[1]?.tokens).toEqual(one.tokens);
      expect(w.read((s) => s.spentSince("2000-01-01"))).toBeCloseTo(one.usd * 2, 6);
    },
  );

  it("counts at all it set aside when its engine died and its model has no price", async () => {
    await start("nothing", "nothing");
    await w.go();
    await w.go();
    asLeftByADeadEngine(w.file("conductor.db"), 2);
    sql("UPDATE attempts SET usd = 0 WHERE attempt = 2"); // no price, so none was seen
    const { runner } = w.newEngine();
    runner.deps.prices = () => Promise.reject(new Error("no price for its model"));
    await runner.recover();
    const [, two] = w.attempts();
    expect(two?.outcome).toBe("orphaned");
    expect(two?.usd).toBeGreaterThanOrEqual(two?.usd_budget ?? Number.POSITIVE_INFINITY);
    expect(await w.log(2)).toMatch(
      /no price for its model; it counts at \$[\d.]+, all it set aside/,
    );
  });

  it.each<[string, Act, number]>([
    ["nothing when it never said anything of its own", "limit", 0],
    ["what it was seen to spend when its transcript is gone", "nothing", 1],
  ])("counts at %s, never at Claude's total", async (_, act, times) => {
    await start("nothing", act);
    await w.go();
    const one = w.attempts()[0]?.usd ?? 0;
    // Asked as a run ends without a PR, before its usage is read.
    w.github.fail = (args) => {
      if (args.join(" ").startsWith("pr list")) rmSync(w.w.claudeProjects, { recursive: true });
    };
    await w.go();
    expect(w.attempts()).toHaveLength(2);
    expect(w.attempts()[1]?.usd).toBeCloseTo(one * times, 6);
  });

  it("isn't said to start over while it is being set up", async () => {
    await start("nothing", "nothing");
    await w.go();
    const said: unknown[] = [];
    w.github.fail = (args) => {
      if (args.join(" ").startsWith("issue view 7 --json labels")) said.push(same());
    };
    const same = () =>
      w.read((store) => {
        const ticket = store.routedTicket(KEY.repo, KEY.number);
        return ticket?.state === "running" && againView(store, ticket, 2).again;
      });
    await w.go();
    const why = "It ended without handing in any work.";
    expect(said).toEqual([{ try: 2, most: 2, why, same: null }]);
    expect(w.read((s) => s.resumed({ ...KEY, attempt: 2 }))).toBe(true);
    // Nor is the last look that waits to start: it isn't known of that one yet.
    const { state, again } = await w.shown();
    expect([state, again]).toEqual(["approved", { try: 2, most: 2, why, same: null, look: true }]);
  });

  it("says that it starts over from the moment that is known", async () => {
    await start("nothing", "hangs");
    await w.go();
    rmSync(dirname(kept()), { recursive: true });
    await working();
    expect((await w.shown()).again?.same).toBe(false);
  });

  it("is told what others put on its pull request since", async () => {
    await start("pr", "nothing");
    await w.go();
    const head = await theirs();
    await sentBack(head);
    await w.approve(); // a fix on top of their commits waits for this
    await w.go();
    const { args = [], brief = "" } = (await lastCall()) ?? {};
    expect(args).toContain("--resume");
    expect(brief).toContain("Commits that aren't yours are on the pull request's branch");
    expect(brief).toContain("Their own change");
    expect(brief).toContain("theirs.md");
    expect(brief).not.toContain("Write the page"); // its own work, which it remembers
  });

  /** Someone else's commit on the run's PR. */
  async function theirs(): Promise<string> {
    const { git } = w;
    git("fetch", "-q", "origin");
    git("checkout", "-q", "-B", "theirs", `origin/${w.attempts()[0]?.branch}`);
    writeFileSync(join(w.w.checkout, "theirs.md"), "theirs\n");
    git("add", ".");
    git("commit", "-qm", "Their own change");
    git("push", "-q", "origin", `HEAD:refs/heads/${w.attempts()[0]?.branch}`);
    git("checkout", "-q", "main");
    return w.github.head;
  }

  /** The PR's review asks for a fix at `head`. */
  async function sentBack(head: string) {
    const { owner_pid = 0, owner_started = "" } = w.attempts()[0] ?? {};
    const now = w.clock.now;
    const input = await routingInput(REGISTRY, w.file("settings"), w.runner.agents);
    const result = { ...answer("fix", ["blocker"]), adapter: "claude" } as unknown as ReviewResult;
    const review = {
      ...{ ...KEY, head, attempt: 1, pr: PR, adapter: "claude", owner_pid, owner_started },
      started_at: now.toISOString(),
    };
    w.read((store) => {
      store.startReview(review, 0);
      store.endReview(review, { result, comment: "", usd: 0, ended_at: now.toISOString() });
      const ticket = store.routedTicket(KEY.repo, KEY.number);
      if (!ticket) throw new Error("no ticket");
      applyVerdict(
        store,
        ticket,
        { pr: PR, head, result },
        { input, most: 2, tries: 2, held: null, now },
      );
    });
  }
});

describe("after a last look, a new try", { timeout: 60_000 }, () => {
  const again = async () => {
    w.requeue();
    await w.sync();
    await w.approve();
    await w.go();
    return (await lastCall()) as NonNullable<Awaited<ReturnType<typeof lastCall>>>;
  };
  const READ_ONLY = "this clone is read-only";

  it("goes on with the conversation before it, told what it found, and may change things", async () => {
    await start("nothing", "nothing", "looks", "pr");
    await w.go(3);
    const { args, before, brief } = await again();
    expect(args).toContain("--resume");
    expect(before).toContain("## AGENTS.md");
    expect(before + brief).not.toContain(READ_ONLY);
    expect(brief).toContain("Both took the page for generated.");
    expect(w.state()).toBe("in_review");
  });

  it("has the whole brief when the look had started over", async () => {
    await start("nothing", "nothing", "looks", "pr");
    await w.go(2);
    rmSync(dirname(kept()), { recursive: true });
    await w.go();
    expect((await lastCall())?.act).toBe("looks");
    const { args, before, brief } = await again();
    expect(args).not.toContain("--resume");
    expect(brief).toContain("## AGENTS.md");
    expect(before + brief).not.toContain(READ_ONLY);
  });
});

describe("a ticket's kept conversation", { timeout: 60_000 }, () => {
  it("isn't gone on with by another agent, and the log says why", async () => {
    await start("nothing", "nothing");
    await w.go();
    sql("UPDATE attempts SET agent = 'another'");
    await w.go(); // which needs a new yes: that agent's model isn't listed here
    await w.approve();
    await w.go();
    expect(w.attempts()).toHaveLength(2);
    expect((await lastCall())?.args).not.toContain("--resume");
    expect(await w.log(2)).toContain("another agent had the earlier conversation");
  });

  it("stays while its closed ticket is still worked on, and goes after", async () => {
    await start("nothing", "hangs");
    await w.go();
    await working();
    w.github.issue = { ...w.github.issue, state: "CLOSED" };
    await w.sync();
    await w.runner.dropConversations();
    expect(w.conversations()).toHaveLength(1);
    await stopped();
    await w.runner.dropConversations();
    expect(w.conversations()).toEqual([]);
  });

  it("goes when the next one can't be kept in its place, so nothing goes on from it", async () => {
    await start("nothing", "nothing", "looks");
    await w.go();
    mkdirSync(join(dirname(kept()), "2.jsonl", "in the way"), { recursive: true });
    await w.go();
    expect(await w.log(2)).toContain("couldn't keep its conversation");
    expect(filesUnder(w.file("conversations"), [])).toEqual([]);
    await w.go();
    expect((await lastCall())?.act).toBe("looks");
    expect((await lastCall())?.args).not.toContain("--resume");
  });

  describe("that can't be deleted", () => {
    afterEach(() => vi.restoreAllMocks());

    /** Conversations of tickets that are gone, the first of them in a folder that can't be emptied. */
    const gone = () => {
      const dirs = [1, 2].map((number) => join(w.file("conversations"), KEY.repo, String(number)));
      for (const dir of dirs) {
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "1.jsonl"), "{}\n");
      }
      chmodSync(dirs[0] as string, 0o500);
      return dirs[0] as string;
    };

    it("doesn't keep the others, and the board says so until it is gone", async () => {
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      await start();
      const first = gone();
      await w.runner.dropConversations();
      await w.runner.dropConversations();
      expect(w.conversations()).toEqual([join(first, "1.jsonl")]);
      expect((await w.board()).left_conversations).toEqual([1]);
      expect(errors).toHaveBeenCalledTimes(1);
      chmodSync(first, 0o700);
      await w.runner.dropConversations();
      expect(w.conversations()).toEqual([]);
      expect(await w.board()).not.toHaveProperty("left_conversations");
    });

    it("isn't gone on with", async () => {
      await start("nothing", "nothing");
      await w.go();
      const dir = dirname(kept());
      chmodSync(dir, 0o500);
      w.read((store) => store.setLeft(KEY, true));
      vi.spyOn(console, "error").mockImplementation(() => {});
      await w.go();
      expect((await lastCall())?.args).not.toContain("--resume");
      expect(await w.log(2)).toContain("its earlier conversation is out of date");
      expect(await w.board()).not.toHaveProperty("left_conversations"); // the new one took its place
    });
  });
});
