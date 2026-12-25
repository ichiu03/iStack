// A check has no time limit of its own, so one whose claude hangs is found by its silence (review/claude.ts).
import { expect, it } from "vitest";
import { type GroupRun, runGroup } from "../src/review/claude.ts";
import { ReviewFailure } from "../src/review/port.ts";

const run = (script: string, more: Partial<GroupRun> = {}) =>
  runGroup({
    ...{ command: "sh", args: ["-c", script], cwd: process.cwd(), env: process.env, stdin: "" },
    ...{ signal: new AbortController().signal, line: () => true, quietMs: 2000, ...more },
  });

it("stops a claude that says nothing for long, which blames no reviewer", async () => {
  const error = await run("echo started; exec sleep 60").catch((one) => one);
  expect(error).toBeInstanceOf(ReviewFailure);
  expect(error).toMatchObject({ ofThisReview: true, costUsd: null });
});

it("lets one go on that says something now and then, however long all of it takes", async () => {
  const words = "for n in 1 2 3 4 5 6 7 8; do echo $n; sleep 0.4; done";
  expect(await run(words)).toBe("1\n2\n3\n4\n5\n6\n7\n8\n");
});

it("never takes a command that isn't an agent for one that hangs", async () => {
  expect(await run("sleep 2.5; echo done", { line: undefined })).toBe("done\n");
});
