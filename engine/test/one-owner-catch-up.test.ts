// What the catch-up says of a ticket one agent sees through: nothing to decide while it goes on by
// itself, and once it is the user's, why, in iStack's words apart from the agent's.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import {
  approvedWorld,
  asLeftByADeadEngine,
  type OneOwnerWorld,
} from "../../test-support/one-owner-world.ts";
import { unapprove } from "../src/conductor/approval.ts";
import { catchUp } from "../src/conductor/catch-up.ts";

let w: OneOwnerWorld;
afterEach(() => w.close());

const report = () => {
  const { storeFile, registryFile, settingsFile, gh } = w.runner.deps;
  const files = { storeFile, registryFile, settingsFile };
  return catchUp({ repo: KEY.repo, ...files, gh, now: () => w.clock.now }, "requested");
};

describe("the catch-up", { timeout: 60_000 }, () => {
  it("asks nothing of the user while the next try, or the last look, starts by itself", async () => {
    w = await approvedWorld("nothing", "nothing");
    for (const next of ["Its next try", "Its last look"]) {
      await w.go();
      const { waiting, stuck } = await report();
      expect(waiting).toEqual([]);
      expect(stuck).toMatchObject([
        { number: KEY.number, doing: `${next} is about to start by itself.` },
      ]);
    }
  });

  it("says when a try that was cut short goes on, and what it waits for", async () => {
    w = await approvedWorld("limit");
    await w.go();
    const { waiting, stuck } = await report();
    expect(waiting).toEqual([]);
    expect(stuck[0]?.doing).toMatch(/^Its next try starts by itself\. Waiting: ./);
  });

  it("has what the last look found as the agent's words, not iStack's", async () => {
    w = await approvedWorld("nothing", "nothing", "looks");
    await w.go(3);
    expect((await report()).waiting).toMatchObject([
      {
        ...{ for: "stopped", said: "Both took the page for generated. It is not." },
        why: "It failed twice, so it came back to you. It ended without handing in any work.",
        recommended: { pick: "Change what its ticket asks for, then try again." },
      },
    ]);
  });

  const hasSecret = () => {
    w.github.pr.body += `\nghp_${"a".repeat(36)}\n`;
  };
  const recommended = { pick: "Check the pull request for a password or a key first." };

  /** A run whose PR holds the secret, with iStack quit while it scans the PR. */
  async function quitsAsItLooks() {
    hasSecret();
    w.github.fail = (args) => {
      if (args[1] === "diff") void w.runner.stopAll();
    };
    await w.go();
  }

  /** The secret is told, in the window and in the catch-up, and nothing goes on by itself. */
  async function waitsForTheSecret() {
    const why = expect.stringContaining("replace that one and close the pull request first");
    expect(w.attempts()).toMatchObject([
      { outcome: "orphaned", reason: expect.stringMatching(/a secret: .+; the engine stopped/) },
    ]);
    expect(await w.shown()).toMatchObject({
      ...{ state: "awaiting_approval", yes_again: why },
      last_try: {
        why: expect.stringMatching(/^What it wrote holds something that looks like a password/),
      },
    });
    expect((await report()).waiting).toMatchObject([{ for: "yes", why, recommended }]);
    await w.go();
    expect(w.attempts()).toHaveLength(1);
  }

  it("asks for the secret on a pull request to be seen to when iStack quit as it looked", async () => {
    w = await approvedWorld("pr", "pr");
    await quitsAsItLooks();
    await waitsForTheSecret();
  });

  const undo = () => w.read((store) => unapprove(store, KEY, w.clock.now));

  it("still asks for it after an approval that was undone, but not after a run used one", async () => {
    w = await approvedWorld("pr", "nothing");
    await quitsAsItLooks();
    for (let twice = 0; twice < 2; twice++) {
      await w.approve();
      expect(await w.shown()).not.toHaveProperty("yes_again");
      undo();
      await waitsForTheSecret();
    }
    await w.approve();
    await w.go(); // fails, so its next try is queued by that yes
    undo();
    expect(await w.shown()).toMatchObject({ state: "awaiting_approval" });
    expect(await w.shown()).not.toHaveProperty("yes_again");
  });

  it("asks for it when the next engine finds it, in a run that an engine died in", async () => {
    w = await approvedWorld("pr", "pr");
    await w.go();
    hasSecret();
    asLeftByADeadEngine(w.file("conductor.db"), 1);
    expect(await w.newEngine().runner.recover()).toBe(1);
    await waitsForTheSecret();
    asLeftByADeadEngine(w.file("conductor.db"), 1, true);
    await w.newEngine().runner.recover();
    await waitsForTheSecret();
  });

  it("asks for the secret on a pull request to be seen to, not for another try", async () => {
    w = await approvedWorld("pr", "pr");
    hasSecret();
    await w.go();
    expect((await report()).waiting).toMatchObject([
      { for: "yes", why: expect.stringContaining("replace that one"), recommended },
    ]);
    await w.approve();
    await w.go();
    expect((await report()).waiting).toMatchObject([{ for: "stopped", recommended }]);
  });
});
