// A plan whose run was stopped before it ended is shown as that, with why, since more of it may have been to
// come; and a key that markup breaks up is found once the plan is plain, as is one in a question of taste.
import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issue } from "../../test-support/github-fake.ts";
import { type OneOwnerWorld, oneOwnerWorld, sqlOn } from "../../test-support/one-owner-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { readPlan } from "../src/conductor/agent-words.ts";
import { readTastes } from "../src/conductor/taste.ts";

const HIGH = issue(
  7,
  DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one)),
);

describe("a plan whose run was stopped", { timeout: 60_000 }, () => {
  let w: OneOwnerWorld;
  afterEach(() => w.close());
  const start = async (...acts: Parameters<typeof oneOwnerWorld>) => {
    w = await oneOwnerWorld(...acts);
    w.github.issue = HIGH;
    await w.sync();
    await w.approve();
  };
  /** Its agent has written its plan, and goes on for ever. */
  async function written() {
    await start("plans-and-hangs", "plans");
    w.pass(60_000);
    await w.starts.poll();
    const plan = w.file("runs/owner/repo/issue-7-1.out/plan.md");
    await vi.waitFor(() => expect(existsSync(plan)).toBe(true), { timeout: 20_000 });
  }

  it("at its time limit says so, and why", async () => {
    await written();
    const real = Date.now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => real() + 15.1 * 60_000);
    try {
      await vi.waitFor(() => expect(w.attempts()[0]?.outcome).toBe("planned"), { timeout: 20_000 });
    } finally {
      clock.mockRestore();
    }
    await w.runner.idle();
    expect(w.attempts()[0]?.reason).toMatch(/^past its time budget/);
    expect((await w.shown()).plan).toMatchObject({
      ...{ step: "waits", cut_short: "It took longer than it may." },
      words: { changes: expect.anything() },
    });
  });

  it("as iStack closed says so too, and the next plan, whole, doesn't", async () => {
    await written();
    await w.runner.stopAll();
    await w.runner.idle();
    expect((await w.shown()).plan?.cut_short).toBe("iStack closed while it was working.");
    sqlOn(w.file("conductor.db"), "UPDATE plans SET asked = 'Do less.'");
    await w.approve();
    await w.go();
    const { plan } = await w.shown();
    expect([plan?.step, plan?.asked, plan?.cut_short]).toEqual(["waits", null, undefined]);
  });

  it("in words that aren't iStack's own says no more than that", async () => {
    await start("plans");
    await w.go();
    expect((await w.shown()).plan?.cut_short).toBeUndefined();
    sqlOn(w.file("conductor.db"), "UPDATE attempts SET reason = 'rm /Users/x said no'");
    expect((await w.shown()).plan?.cut_short).toBe("Something went wrong while it was working.");
  });
});

describe("a key broken up", () => {
  const KEY = `AKIA${"Q7".repeat(8)}`;
  const split = `AKIA**${"Q7".repeat(4)}**${"Q7".repeat(4)}`;

  it("by markup in a plan is found once that is gone: it is no plan the user can okay", () => {
    for (const key of [KEY, split]) {
      const read = readPlan(`## What will change\nIt signs in with ${key} now.\n`, "/clone");
      expect(read).toEqual({
        words: null,
        why: "its plan holds what looks like a secret: an AWS access key",
      });
    }
    expect(readPlan("## What will change\nIt signs in.\n", "/clone").words?.changes).toEqual([
      "It signs in.",
    ]);
    expect(readPlan(null, "/clone")).toEqual({ words: null });
  });

  it("by markup or JSON's own signs in a question of taste leaves none of them", () => {
    const question = { question: "Blue?", pick: "Yes", others: ["No"] };
    const file = (key: string) =>
      `[${JSON.stringify(question)}, {"question": "With ${key}?", "pick": "Yes", "others": ["No"]}]`;
    expect(readTastes(file("care"), "/clone")).toHaveLength(2);
    for (const key of [split, KEY.replace("K", String.raw`\u004b`)]) {
      expect(readTastes(file(key), "/clone")).toEqual([]);
    }
  });
});
