// A fix the user says yes to asks GitHub first how risky the pull request really is, and never starts
// without the answer: one that turned out high risk is planned before it is built.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type MergeWorld, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, PR } from "../../test-support/review-world.ts";
import { type BoardTicket, ROUTES } from "../src/api.ts";

let m: MergeWorld;
afterEach(() => m.close());

const shown = async () =>
  (await m.ask("GET", ROUTES.conductorBoard)).body.tickets[0] as BoardTicket;
/** GitHub doesn't show the pull request's files, until it is `back`. */
const filesFail = () => {
  m.w.github.fail = (args) => {
    if (args.some((arg) => arg.includes(`pulls/${PR}/files`))) throw new Error("HTTP 502");
  };
};
const back = () => {
  m.w.github.fail = () => {};
};
/** What its review asks to fix is high risk by its files, of which GitHub showed one that isn't before the
 * review, and none when a fix was asked for. */
async function unseen() {
  m = await mergeWorld([
    () => {
      Object.assign(m.w.runner.deps, { gh });
      filesFail();
      return answer("fix", ["major"]);
    },
  ]);
  await mkdir(join(m.w.file("author"), "ci"));
  await m.w.push({ "ci/judge.ts": "export {};\n" });
  const { gh } = m.w.runner.deps;
  Object.assign(m.w.runner.deps, { gh: m.gh }); // which shows these files until its review has begun
  m.github.files = [{ filename: "page-1.md", status: "added" }];
  await m.w.review();
  const { state, plan } = await shown();
  expect([state, plan]).toEqual(["awaiting_approval", undefined]); // it waits as a fix on others' commits
}

it("is planned first when only its start learns that it is high risk", async () => {
  await unseen();
  back();
  await m.w.run();
  expect(m.w.runs).toHaveLength(2);
  expect(m.w.runs.at(-1)).toMatchObject({ attempt: { fix_pr: PR }, plan: {} });
  expect((await shown()).plan?.raised).toMatch(/high risk though its ticket says low/);
});

it("doesn't start while GitHub can't say", async () => {
  await unseen();
  expect((await m.w.run()).at(-1)).not.toBe(200);
  expect(m.w.runs).toHaveLength(1);
  expect(m.state()).toBe("approved");
  back();
  await m.w.run();
  expect(m.w.runs.at(-1)).toMatchObject({ plan: {} });
});
