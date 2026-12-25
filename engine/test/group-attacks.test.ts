// Ways past the group of fresh agents that an attack on it found, each closed: a small fix of what is high
// risk, or of a ticket or a check that isn't what the group judged; a ticket that turns high risk after one
// agent passed it; and what a check that crashed or was asked again counts toward the day.
import { readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  changed,
  crashes,
  type GroupWorld,
  groupWorld,
  PLAIN,
  RISKY,
} from "../../test-support/group-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { answer, hanging, PR } from "../../test-support/review-world.ts";
import { groupPassed } from "../src/conductor/group.ts";
import { Runner } from "../src/conductor/run.ts";
import type { TicketStore } from "../src/conductor/store.ts";
import type { ReviewInput } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };
const ship = safely();
/** As a ticket labelled high needs it: with what makes the change safe. */
const safe = answer("ship", [], { safety: { status: "proven", fact: "It is text.", why: "" } });
const fail = answer("fix", ["major"]);

let g: GroupWorld;
afterEach(() => g?.close());

const change = <T>(work: (store: TicketStore) => T) => g.w.inStore(work);
const passed = () =>
  change((store) => groupPassed(store, g.w.key, { pr: PR, head: g.w.github.head }));
const file = (filename: string, more: object = {}) => ({ filename, status: "modified", ...more });

/** The user okays the ticket with another text. */
const rewritten = (body: string) =>
  change((store) => {
    const { repo, number } = g.w.key;
    store.setBody(repo, number, body);
    store.approveBody(repo, number);
  });
const changedTo = (status: string, lines: number, name: string) => {
  const one = changed(lines, name);
  return { ...one, files: one.files.map((file) => ({ ...file, status })) };
};

describe("a small fix", FLOW, () => {
  /** A group that failed a change of `files`, then its fix, `fix` as GitHub compares the two. */
  async function fixed(files: typeof RISKY, fix: unknown) {
    g = await groupWorld([ship, fail, ship, ship, ship, ship], files);
    g.since.set(g.w.github.head, fix);
    await g.fixed();
    return () => g.review();
  }
  const JUDGES = [".github/workflows/ci.yml", "engine/src/conductor/merges.ts"];
  const GROUP = "engine/src/conductor/group.ts";

  it.each([
    ["the money limits", RISKY, changed(5, "engine/src/registry.ts")],
    [
      "what judges a change",
      [...JUDGES, GROUP].map((one) => file(one)),
      changed(16, ...JUDGES, GROUP),
    ],
  ])("of %s is looked at by the whole group", async (_, files, fix) => {
    await (await fixed(files, fix))();
    expect(g.seen).toHaveLength(6);
    expect(passed()).toBe(true);
  });

  it.each<[string, () => unknown]>([
    ["of a ticket that says something else now", () => rewritten("Say hello in Dutch.")],
    ["whose builder disputes what the group found", () => g.disputed("Problem 1 isn't one.")],
  ])("%s is looked at by the whole group", async (_, then) => {
    const review = await fixed(RISKY, changed(5, "a.ts"));
    then();
    await review();
    expect(g.seen).toHaveLength(6);
  });

  it("is looked at by one when the only dispute was there before the group looked", async () => {
    const review = await fixed(RISKY, changed(5, "a.ts"));
    g.disputed("Problem 1 isn't one.", "2020-01-01T00:00:00.000Z");
    await review();
    expect(g.seen).toHaveLength(4);
  });

  it("of a file the group saw is looked at by one, whose pass ends once the ticket says something else", async () => {
    await (await fixed(RISKY, changed(5, "a.ts")))();
    expect(g.seen).toHaveLength(4);
    expect(passed()).toBe(true);
    rewritten("Say hello in Dutch.");
    expect(passed()).toBe(false);
  });

  it.each([
    ["a file the group never saw", changed(5, "new.ts")],
    [
      "a renamed file",
      {
        ...changed(2, "a.ts"),
        files: [{ ...changed(2, "a.ts").files[0], status: "renamed", previous_filename: "b.ts" }],
      },
    ],
    [
      "a file only renamed",
      {
        status: "ahead",
        files: [file("a.ts", { status: "renamed", previous_filename: "b.ts", changes: 0 })],
      },
    ],
    ["a deleted file added back", changedTo("added", 5, "a.ts")],
    ["a changed picture", { status: "ahead", files: [file("e2e/a.png", { changes: 0 })] }],
    [
      "a deleted picture",
      { status: "ahead", files: [file("a.png", { status: "removed", changes: 0 })] },
    ],
    [
      "a changed binary in a test folder",
      { status: "ahead", files: [file("engine/test/a.bin", { changes: 0 })] },
    ],
  ])("with %s is looked at by the whole group", async (_, fix) => {
    const files = [
      ...RISKY,
      ...["e2e/a.png", "a.png", "engine/test/a.bin"].map((one) => file(one)),
    ];
    await (await fixed(files, fix))();
    expect(g.seen).toHaveLength(6);
  });

  it("with more than it says in its few lines is looked at by the whole group", async () => {
    const fix = changed(1, "a.ts");
    const long = fix.files.map((one) => ({ ...one, patch: `@@ -1 +1 @@\n+${"x".repeat(10_000)}` }));
    await (await fixed(RISKY, { ...fix, files: long }))();
    expect(g.seen).toHaveLength(6);
  });
});

describe("a ticket that turns high risk after one agent passed it", FLOW, () => {
  const labelled = (risk: string) => {
    const { repo, number } = g.w.key;
    const issue = { repo, number, title: "Docs", type: "docs", size: "S", complexity: "low" };
    const filed = { github: "open" as const, filed_at: "2026-12-18T00:00:00Z" };
    change((store) => store.upsert({ ...issue, ...filed, risk }, g.now()));
  };
  /** Looks again as often as it takes for anything asked twice to show. */
  const looks = async (watch = g.w.reviews) => {
    for (let n = 0; n < 4; n += 1) {
      await watch.poll();
      await watch.idle();
    }
  };

  /** What a new engine makes of it: who was asked by then, and whether the group passed it. */
  const restarted = async () => {
    const next = g.w.watch();
    await looks(next);
    await next.stop();
    return [g.seen.length, passed()];
  };

  it("is asked of the group once its label says high, and once only", async () => {
    g = await groupWorld([ship, safe, safe, safe], PLAIN);
    await looks();
    expect([g.seen.length, passed()]).toEqual([1, false]);
    labelled("high");
    await looks();
    expect([g.seen.length, passed()]).toEqual([4, true]);
    labelled("medium");
    labelled("high");
    await looks();
    expect(g.seen).toHaveLength(4);
  });

  it("is asked of the group by a new engine that rates its files high, and once only", async () => {
    g = await groupWorld([ship, ship, ship, ship], PLAIN);
    await looks();
    g.github.files = RISKY; // as a newer engine's rules rate them
    for (const _ of [1, 2]) expect(await restarted()).toEqual([4, true]);
  });

  it("keeps the one's word while reviews are off, or GitHub can't say", async () => {
    g = await groupWorld([ship, ship, ship, ship], PLAIN);
    await looks();
    labelled("high");
    const settings = g.w.file("agents.yaml");
    const on = readFileSync(settings, "utf8");
    writeFileSync(settings, on.replace(/(\nreview:\n(?: .*\n)*? +enabled: )true/, "$1false"));
    await looks();
    expect([g.seen.length, g.last()?.verdict]).toEqual([1, "ship"]);
    writeFileSync(settings, on);
    g.offlineFiles();
    await looks();
    expect([g.seen.length, g.last()?.verdict]).toEqual([1, "ship"]);
    g.onlineFiles();
    await looks();
    expect(g.seen).toHaveLength(4);
  });

  it("keeps the word of the one that looked again after a small fix, until its text changes", async () => {
    g = await groupWorld([ship, fail, ship, ship, safe, safe, safe]);
    g.since.set(g.w.github.head, changed(5, "a.ts"));
    await g.fixed();
    await looks();
    labelled("high");
    expect(await restarted()).toEqual([4, true]);
    rewritten("Say hello in Dutch.");
    expect(await restarted()).toEqual([7, true]);
  });

  /** A small fix that one of the group passed. */
  async function smallFixPassed() {
    g = await groupWorld([ship, fail, ship, ship, ship, ship, ship]);
    const whole = g.w.github.head;
    g.since.set(whole, changed(5, "a.ts"));
    await g.fixed();
    await looks();
    expect([g.seen.length, passed()]).toEqual([4, true]);
    return whole;
  }

  it("is asked of the whole group when a new engine rates what the small fix touched as high", async () => {
    const whole = await smallFixPassed();
    g.since.set(whole, changed(5, "engine/src/registry.ts")); // as its newer rules would rate a.ts
    for (const _ of [1, 2]) expect(await restarted()).toEqual([7, true]);
  });

  it("is asked of the whole group when another agent had failed the small fix as it is", async () => {
    await smallFixPassed();
    const db = new DatabaseSync(g.w.file("conductor.db")); // as an engine before this rule left it
    const { repo, number } = g.w.key;
    const row = db.prepare("INSERT INTO failed_heads VALUES (?, ?, ?, 'main')");
    row.run(repo, number, g.w.github.head);
    db.close();
    for (const _ of [1, 2]) expect(await restarted()).toEqual([7, true]);
  });

  it("is asked of the whole group when what the small fix came on top of no longer counts", async () => {
    g = await groupWorld([ship, fail, ship, ship, fail, ship, ship, ship, ship, ship]);
    const first = g.w.github.head;
    await g.fixed("new.md"); // a file the group didn't see, so all of it looks
    await looks();
    const second = g.w.github.head;
    for (const one of [first, second]) g.since.set(one, changed(5, "a.ts"));
    await g.fixed();
    await looks();
    expect([g.seen.length, passed()]).toEqual([7, true]);
    change((store) => store.withdrawReview({ ...g.w.key, head: second }));
    expect((await restarted())[0]).toBeGreaterThan(7);
  });

  it("keeps the group's pass that came in while a slower engine still looked at the one's", async () => {
    g = await groupWorld([ship, ship, ship, ship], PLAIN);
    await looks();
    g.github.files = RISKY;
    const { promise: held, resolve: go } = Promise.withResolvers<void>();
    const { promise: begun, resolve: begins } = Promise.withResolvers<void>();
    g.github.before = async (args) => {
      if (!args.at(-1)?.includes("/files")) return;
      g.github.before = async () => undefined;
      begins();
      await held;
    };
    const slow = g.w.watch();
    const looking = slow.poll();
    await begun;
    expect(await restarted()).toEqual([4, true]);
    go();
    await looking;
    await slow.idle();
    await slow.stop();
    expect([g.seen.length, passed()]).toEqual([4, true]);
  });
});

describe("code a check failed", FLOW, () => {
  it("is still the group's when CI fails between the user's Review again and the check", async () => {
    g = await groupWorld([fail, ship, ship, ship], PLAIN);
    await g.review();
    await g.again();
    await g.redThenGreen();
    expect(g.seen).toHaveLength(4);
    expect(g.last()?.result?.group?.why).toBe("a check failed this very code before");
  });
});

describe("what a check counts toward the day", FLOW, () => {
  const spent = (since = "2000-01-01") => change((store) => store.spentSince(since));

  /** The reviews of an engine that isn't there any more. */
  const gone = () => {
    const runner = new Runner(g.w.runner.deps);
    runner.owner = async () => ({ pid: 2 ** 22 + 1, started: "gone" });
    return g.w.watch(runner);
  };

  it("is nothing, after a crash before the first of them was asked", async () => {
    g = await groupWorld([hanging().hang]);
    const before = spent();
    const crashed = gone();
    await crashed.poll();
    const next = g.w.watch();
    g.w.github.ci = "pending"; // so nothing starts again
    await next.poll();
    expect(spent() - before).toBe(0);
    await Promise.all([crashed.stop(), next.stop()]);
  });

  it("is what was spent and what was seen of the one that was running, after a crash", async () => {
    const { hang, reviewing } = hanging();
    const seen = (input: ReviewInput) => {
      input.spent?.(0.5);
      return hang(input);
    };
    g = await groupWorld([ship, crashes, seen]);
    const before = spent();
    const crashed = gone();
    await crashed.poll();
    await reviewing;
    expect(spent() - before).toBe(1 + 2 + 0.5);
    const next = g.w.watch();
    g.w.github.ci = "pending"; // so nothing starts again
    await next.poll();
    expect(spent() - before).toBe(1 + 2 + 0.5);
    await Promise.all([crashed.stop(), next.stop()]);
    expect(spent() - before).toBe(1 + 2 + 0.5);
  });

  it("counts on the day of each check, for a commit checked again on a later one", async () => {
    g = await groupWorld([answer("block"), answer("block"), ship], PLAIN);
    const before = spent();
    await g.review();
    for (const checks of [2, 3]) {
      g.pass(24 * 3_600_000);
      const day = g.now().toISOString();
      expect(spent(day)).toBe(0);
      await g.w.reviewAgain();
      await g.review();
      expect(g.seen).toHaveLength(checks);
      expect([spent(day), spent() - before]).toEqual([1, checks]);
    }
  });
});
