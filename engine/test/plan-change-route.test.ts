// What the window asks of the engine for a plan: a change to one that waits, refused for any other
// ticket; and that a ticket of low or medium risk is given to its agent to build at once.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO, issue } from "../../test-support/github-fake.ts";
import { type StartsWorld, startsWorld } from "../../test-support/starts-world.ts";
import { DOCS_TICKET } from "../../test-support/worker-fake.ts";
import { ROUTES } from "../src/api.ts";

describe("asking for a change to a plan, over HTTP", () => {
  let s: StartsWorld;
  beforeEach(async () => {
    const high = DOCS_TICKET.map((one) => one.replace("risk:low", "risk:high"));
    s = await startsWorld(issue(7, high), issue(8, DOCS_TICKET));
  });
  afterEach(() => s.close());
  const post = (number: number, text: unknown, version = "0".repeat(16)) =>
    s.post(ROUTES.conductorPlanChange, { repo: FAKE_REPO, number, version, text });

  it("refuses a ticket with no plan waiting, no words, and too many", async () => {
    const [seven, eight] = [await s.shown(7), await s.shown(8)];
    expect(eight.plan).toBeUndefined();
    for (const one of [seven, eight]) {
      const refused = await post(one.number, "Do less.", one.waiting?.version);
      expect(refused).toMatchObject({ status: 409, body: { error: /no plan that waits/ } });
    }
    expect((await post(7, "  ")).status).toBe(400);
    expect((await post(7, "x".repeat(4001))).status).toBe(400);
    expect((await post(7, 3)).status).toBe(400);
    expect(s.state(7)).toBe("awaiting_approval");
  });

  it("isn't needed for low or medium risk, which start building right away", async () => {
    await s.start(8);
    expect(s.runs[0]?.context.plan).toBeUndefined();
    expect(s.attempts(8)[0]?.outcome).toBe("running");
    await s.start(7);
    expect(s.runs[1]?.context.plan).toEqual({});
  });
});
