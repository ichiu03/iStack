// A fresh agent's checks of a web app that couldn't be opened (exit code 125, prove/web.ts): on the old version
// that shows nothing of the change, and nothing against it when the new one's can't be opened either.
import { expect, it } from "vitest";
import { ADA, both, checked, PASS, PLAN, said } from "../../test-support/check-world.ts";

/** What the review makes of checks that end so on the old version and on the new one. */
async function ending(before: number, after: number, was: "fails" | "holds" = "fails") {
  const text = `process.exit(process.argv[2].endsWith("before") ? ${before} : ${after});`;
  const checks = PLAN.checks.map((one) => ({ ...one, before: was, file: "opens.mjs" }));
  const plan = { checks, files: [{ name: "opens.mjs", text }] };
  const acts = [...both("K1", "opens.mjs"), ...both("K2", "opens.mjs"), { run: ADA }];
  // Where the new one's didn't work either, it blames the change for that.
  const criteria = PASS.criteria.map((one) => ({ ...one, status: "unmet" as const }));
  const answer = after ? said({ verdict: "FAIL", criteria }) : PASS;
  const { result } = await checked({ plan, acts, answer });
  return result;
}

it.each([
  ["neither version's could", 125, 125, "fails"],
  ["neither could, where the old one's was to work", 125, 125, "holds"],
  ["the old one's couldn't, and the new one works", 125, 0, "fails"],
] as const)("shows nothing when %s", async (_, before, after, was) => {
  const { criteria, findings, verdict } = await ending(before, after, was);
  const why = expect.stringContaining("the old version's app couldn't be opened here");
  for (const one of criteria) expect([one.status, one.why]).toEqual(["unproven", why]);
  expect([findings, verdict === "ship"]).toEqual([[], false]);
});

it.each([
  [1, "fails"],
  [0, "holds"],
] as const)(
  "counts against a change after which it no longer opens (%s before)",
  async (before, was) => {
    const { criteria } = await ending(before, 125, was);
    expect(criteria.map(({ status }) => status)).toEqual(["unmet", "unmet"]);
  },
);

it("is told of no skill where the change put a file in the skills' place", async () => {
  const { calls } = await checked({}, { files: { ".claude/skills": "a file", "greet.mjs": "" } });
  expect(calls()).toHaveLength(2); // it planned, and then it checked
});
