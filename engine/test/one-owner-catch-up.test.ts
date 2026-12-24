// What the catch-up says of a ticket one agent sees through: nothing to decide while it goes on by
// itself, and once it is the user's, why, in iStack's words apart from the agent's.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { approvedWorld, type OneOwnerWorld } from "../../test-support/one-owner-world.ts";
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

  it("asks for the secret on a pull request to be seen to, not for another try", async () => {
    w = await approvedWorld("pr", "pr");
    w.github.pr.body += `\nghp_${"a".repeat(36)}\n`;
    const recommended = { pick: "Check the pull request for a password or a key first." };
    await w.go();
    expect((await report()).waiting).toMatchObject([
      { for: "yes", why: expect.stringContaining("replace that one"), recommended },
    ]);
    await w.approve();
    await w.go();
    expect((await report()).waiting).toMatchObject([{ for: "stopped", recommended }]);
  });
});
