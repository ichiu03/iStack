// What the catch-up says of a high-risk ticket whose agent plans before it builds: what the user's yes is
// to, and what came of a run that handed in no plan.
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import type { Act } from "../../test-support/fake-resuming-claude.ts";
import { issue } from "../../test-support/github-fake.ts";
import { type OneOwnerWorld, oneOwnerWorld } from "../../test-support/one-owner-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { catchUp } from "../src/conductor/catch-up.ts";

let w: OneOwnerWorld;
afterEach(() => w.close());

/** What waits for the user once a high-risk ticket's first run did `act`. */
async function waitingAfter(act: Act) {
  w = await oneOwnerWorld(act);
  const high = DOCS_TICKET.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
  w.github.issue = issue(7, high);
  await w.sync();
  await w.approve();
  await w.go();
  const { storeFile, registryFile, settingsFile, gh } = w.runner.deps;
  const deps = { storeFile, registryFile, settingsFile, gh, now: () => w.clock.now };
  return (await catchUp({ repo: KEY.repo, ...deps }, "requested")).waiting;
}

describe("the catch-up on a high-risk ticket", { timeout: 60_000 }, () => {
  it("says that its plan waits for an okay, and leaves that to the user", async () => {
    expect(await waitingAfter("plans")).toMatchObject([
      {
        ...{ for: "yes", why: null },
        what: "Its plan is ready, and nothing is built before you okay it.",
        todo: "Read its plan, then okay it or say what to change.",
        recommended: {
          pick: null,
          why: "Its work is high risk, so whether that plan is right is yours to weigh.",
        },
      },
    ]);
  });

  it.each<[Act, string]>([
    ["nothing", "It ended without a plan you can read."],
    ["plans-a-secret", "Its plan holds something that looks like a password or a key."],
  ])("says why there is no plan (%s), and never that the run was cut short", async (act, why) => {
    const [one] = await waitingAfter(act);
    expect(one).toMatchObject({ for: "yes", again: true });
    expect(one?.why).toContain(why);
    expect(one?.recommended.why).not.toMatch(/cut short/);
  });
});
