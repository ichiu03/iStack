// What the catch-up recommends about a finished PR, by what it really changes (conductor/risk.ts): never
// to merge one that can't be undone, nor one its files or a new label make high risk. Read as the engine
// reads it, over a fake GitHub (test-support/merge-world.ts), so its words are the ones merges.ts writes.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, TICKET } from "../../test-support/review-world.ts";

const PASSED = "Its checks and its review passed.";
const TRY_FIRST = "Try it, then merge it.";

let m: MergeWorld;
beforeEach(async () => {
  m = await mergeWorld();
  await m.w.review();
});
afterEach(() => m.close());

const waits = async () => (await m.catchUp()).waiting.find((one) => one.number === TICKET);

describe.each(["off", "on"] as const)("with merging by itself %s", (auto) => {
  beforeEach(() => m.set(auto));

  it("has no pick for a PR whose own text says it can't be undone, and names that", async () => {
    m.w.github.pr.body += "\n**Door:** one-way (it drops the old rows; cannot be undone)\n";
    const recommended = {
      pick: null,
      why: `${PASSED} But it can't be undone (its pull request says so), so whether to merge it is yours to weigh.`,
    };
    expect(await waits()).toMatchObject({ for: "check", recommended });

    // Found once, it is known without GitHub too, and beside the label.
    m.offline();
    expect((await waits())?.recommended).toEqual({
      ...{
        pick: null,
        why: expect.stringMatching(/It can't be undone \(its pull request says so/),
      },
    });
    m.online();
    m.wantLabel();
    expect(await waits()).toMatchObject({
      ...{ for: "label", recommended: { pick: null } },
      ...{ recommended: { why: expect.stringContaining("it can't be undone") } },
    });
  });

  it("has a PR its files make high risk tried first, and says it is high risk and why", async () => {
    const riskier = { filename: "engine/src/settings.ts", status: "modified" };
    m.github.files = [riskier];
    const raised = "changes engine/src/settings.ts, which is high risk though its ticket says low";
    expect(await waits()).toMatchObject({
      risk: "high",
      recommended: { pick: TRY_FIRST, why: `${PASSED} It ${raised}, so see it work first.` },
    });
  });

  it("goes by a label the ticket was given after iStack last read its issues", async () => {
    const { issue } = m.w.github;
    issue.labels = issue.labels.map((one) => (one.startsWith("risk:") ? "risk:high" : one));
    expect(await waits()).toMatchObject({
      risk: "high",
      recommended: { pick: TRY_FIRST, why: `${PASSED} It is high risk, so see it work first.` },
    });
  });

  it("has no pick for one that changes more files than GitHub lists", async () => {
    const files = Array.from({ length: 3000 }, (_, i) => ({
      filename: `${i}.md`,
      status: "added",
    }));
    m.github.files = files;
    expect((await waits())?.recommended).toEqual({
      ...{ pick: null, why: "It changes more files than GitHub lists, so it waits for you." },
    });
  });
});

describe("a PR that came back with something unproven", () => {
  const criteria = [{ id: "C1", status: "unproven" as const, proof: "", why: "no run shows it" }];
  beforeEach(async () => {
    await m.close();
    m = await mergeWorld([answer("ship", [], { criteria })]);
    await m.w.review();
  });
  const LOOK = "Look at what isn't proven first.";

  it("says it can't be undone, also without GitHub, and never to merge it", async () => {
    m.w.github.pr.body += "\n**Door:** one-way (it drops the old rows; cannot be undone)\n";
    const final = "it can't be undone (its pull request says so)";
    const expected = {
      for: "stopped",
      recommended: { pick: LOOK, why: expect.stringContaining(final) },
      notes: [expect.stringContaining(final)],
      todo: "Look at its pull request on GitHub, or ask for another review.",
    };
    expect(await waits()).toMatchObject(expected);
    m.offline();
    expect(await waits()).toMatchObject(expected);
  });

  it("shows the risk of what it really changes, not its ticket's label", async () => {
    m.github.files = [{ filename: "engine/src/settings.ts", status: "modified" }];
    expect(await waits()).toMatchObject({
      risk: "high",
      notes: [expect.stringMatching(/engine\/src\/settings\.ts, which is high risk/)],
    });
  });
});
