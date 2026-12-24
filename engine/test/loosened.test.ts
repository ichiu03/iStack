// A pull request that loosens a check (ci/loosened.ts finds which) isn't merged by itself, whatever its
// risk and labels, until another agent has proved it right and a second one signed that off; and what
// it loosens, with its agent's reason, is there for the window and the report. Over a real store and
// the engine's routes, with a fake gh (test-support/merge-world.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, PR, PR_BODY, TICKET } from "../../test-support/review-world.ts";
import { type EvidencePage, type LoosenedCheck, ROUTES } from "../src/api.ts";
import { signedOff } from "../src/conductor/loosening.ts";

const FLOW = { timeout: 60_000 };

let m: MergeWorld;
beforeEach(async () => {
  m = await mergeWorld([answer("ship"), answer("ship")]);
});
afterEach(async () => {
  // Nobody but the user touches a label, whatever a loosened check waits for.
  expect(m.github.calls.flat().filter((arg) => /label/.test(arg) && /^--|edit/.test(arg))).toEqual(
    [],
  );
  await m.close();
});

const LIMIT = {
  ...{ filename: "biome.json", status: "modified", changes: 2 },
  patch: '@@ -1 +1 @@\n-  "maxAllowedComplexity": 10\n+  "maxAllowedComplexity": 15',
};
const SILENT = {
  ...{ filename: "app/src/a.ts", status: "added", changes: 1 },
  patch: `@@ -0,0 +1 @@\n+// ${"biome-"}ignore lint/style/x: it reads better`,
};
const PAGE = { filename: "page-1.md", status: "added", changes: 1, patch: "@@ -0,0 +1 @@\n+Hi" };

const NEEDS =
  "which takes a fresh agent's proof and a second sign-off. iStack can't get those yet, so it waits for you";

async function look(...files: object[]) {
  m.github.files = files as never;
  m.pass(5 * MINUTE);
  await m.merges.poll();
  return m.row()?.why ?? null;
}

const page = async () => (await m.ask("POST", ROUTES.evidence, { pr: PR })).body as EvidencePage;

describe("a PR that loosens a check", FLOW, () => {
  it.each(["low", "medium", "high"])(
    "doesn't merge by itself at %s risk, with the user's label on",
    async (risk) => {
      await m.w.review();
      await m.set("on");
      m.rate(risk);
      m.userApproves();
      expect(await look(LIMIT)).toBe(
        `it loosens, or may loosen, the code style check (maxAllowedComplexity), ${NEEDS}`,
      );
      expect(m.asked()).toEqual([]);
      const board = (await m.w.board()).tickets.find((one) => one.number === TICKET);
      expect(board?.run?.merge_wait).toContain("maxAllowedComplexity");

      // The same PR without it goes through, but for a high one.
      expect(await look(PAGE)).toBe(
        risk === "high" ? "it is high risk, so it waits for you" : null,
      );
      expect(m.asked()).toHaveLength(risk === "high" ? 0 : 1);
    },
  );

  it("waits as well where no file is locked: a comment that silences a check in new code", async () => {
    await m.w.review();
    await m.set("on");
    expect(await look(PAGE, SILENT)).toBe(
      `it loosens, or may loosen, the code style check, ${NEEDS}`,
    );
    expect(await look(PAGE, SILENT, LIMIT)).toMatch(/tests-approved label$/);
    m.userApproves();
    expect(await look(PAGE, SILENT, LIMIT)).toBe(
      `it loosens, or may loosen, the code style check and 1 more, ${NEEDS}`,
    );
    expect(await look({ filename: "app/src/big.ts", status: "modified", changes: 9000 })).toMatch(
      /^GitHub doesn't show all it changes, so it may loosen a check, which takes a fresh agent's/,
    );
    expect(m.asked()).toEqual([]);
  });

  it("is shown with what it was, what it becomes and its agent's own reason", async () => {
    const why = "- `biome.json`: up to 15, since the parser needs it.\n- Added `a.test.ts`.";
    m.w.github.pr.body = PR_BODY.replace(/## Test changes\n.*/s, `## Test changes\n${why}\n`);
    m.github.files = [LIMIT, SILENT] as never;
    expect((await page()).loosened).toEqual({
      checks: [
        {
          ...{ check: "the code style check (maxAllowedComplexity)", file: "biome.json" },
          ...{ before: "10", after: "15" },
        },
        {
          ...{ check: "the code style check", file: "app/src/a.ts", before: "looks at every line" },
          after: `// ${"biome-"}ignore lint/style/x: it reads better`,
        },
      ],
      says: "`biome.json`: up to 15, since the parser needs it.",
    });

    await m.w.review();
    await m.set("off");
    m.userApproves();
    const [waiting] = (await m.catchUp()).waiting;
    expect(waiting?.recommended).toMatchObject({
      ...{ pick: null, why: expect.stringMatching(/^It loosens, or may loosen/) },
    });
    expect(waiting?.notes).toContain(
      "It loosens, or may loosen, the code style check (maxAllowedComplexity) in biome.json: it was 10, now 15.",
    );
    expect(waiting?.notes).toContain(
      "Its agent says of that: “`biome.json`: up to 15, since the parser needs it.”",
    );
    expect(waiting?.not_merged).toMatch(/Look closely: it loosens, or may loosen, the code style/);
  });

  it("is told apart from one that loosens nothing, says nothing, or can't be read", async () => {
    m.github.files = [PAGE] as never;
    expect((await page()).loosened).toEqual({ checks: [], says: null });
    m.github.files = [LIMIT] as never;
    expect((await page()).loosened).toMatchObject({ checks: [{ before: "10" }], says: null });
    m.github.before = async (args) => {
      if (args.at(-1)?.includes("/files")) throw new Error("HTTP 502");
    };
    expect((await page()).loosened).toBeNull();
    expect((await page()).ci.state).toBe("success");
  });
});

describe("the proof that a loosening is right", () => {
  const one = { check: "the type check", file: "tsconfig.json", before: "true", after: "false" };
  const two = { ...one, file: "engine/tsconfig.json" };
  const proof = (over: object = {}) => ({
    ...{ head: "a", checks: [one] as LoosenedCheck[], proven_by: "run-1", signed_by: "run-2" },
    ...over,
  });

  it("holds for that commit, those checks and two different agents, and nothing else", () => {
    expect(signedOff(proof(), "a", [one])).toBe(true);
    expect(signedOff(null, "a", [one])).toBe(false);
    expect(signedOff(proof(), "b", [one])).toBe(false);
    expect(signedOff(proof(), "a", [one, two])).toBe(false);
    expect(signedOff(proof(), "a", [{ ...one, after: "gone" }])).toBe(false);
    expect(signedOff(proof({ signed_by: "run-1" }), "a", [one])).toBe(false);
    expect(signedOff(proof({ signed_by: "" }), "a", [one])).toBe(false);
  });
});
