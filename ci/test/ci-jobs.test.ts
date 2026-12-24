// CI's jobs, as the merge rule and iStack's done check rely on them.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runs } from "../../engine/src/review/done-check.ts";

const text = await readFile(join(import.meta.dirname, "../../.github/workflows/ci.yml"), "utf8");
/** Each job's text, by its name. */
const jobs = new Map(
  text
    .slice(text.indexOf("\njobs:\n") + 7)
    .split(/^(?= {2}[a-z]+:$)/m)
    .map((job) => [job.match(/^ {2}([a-z]+):$/m)?.[1] ?? "", job] as const),
);
/** The names GitHub gives a job's steps. */
const steps = (job: string) =>
  [...(jobs.get(job) ?? "").matchAll(/^ {6}- (name|run): (.+)$/gm)].map(([, kind, what]) => ({
    name: kind === "run" ? `Run ${what}` : `${what}`,
  }));
const running = (command: string) =>
  [...jobs.keys()].filter((job) => steps(job).some((step) => runs(step, command)));

describe("the required check", () => {
  const check = jobs.get("check") ?? "";

  it("waits for every other job, and runs even when one failed, as a skipped one counts as passed", () => {
    const others = [...jobs.keys()].filter((job) => job !== "check");
    expect(others.length).toBeGreaterThan(0);
    expect(check).toContain(`\n    needs: [${others.join(", ")}]\n    if: always()\n`);
  });

  it("fails unless each of them succeeded", () => {
    expect(text).not.toContain("continue-on-error"); // with it a job that failed counts as passed
    const [, ...asked] = check.split(/^ {6}- name: /m);
    const results = asked.map((step) => step.match(/needs\.([a-z]+)\.result/)?.[1]);
    expect(results).toEqual(["windows", "units", "code"]);
    for (const step of asked) {
      expect(step).toContain("\n        if: always()\n");
      expect(step.trimEnd()).toMatch(/\n {8}run: test "\$RESULT" = success$/);
    }
  });
});

describe("the done check", () => {
  it("reads the window and the unit tests from the step for all of them, never from one part's", () => {
    for (const command of ["pnpm e2e", "pnpm test"]) expect(running(command)).toEqual(["check"]);
  });

  it("finds the unit tests, lint and the duplicate check", () => {
    expect(running("pnpm test")).toEqual(["check"]);
    for (const command of ["pnpm lint", "pnpm dupes"]) {
      expect(running(command)).toEqual(["code"]);
    }
  });
});

it.each([
  ["window", "windows", "pnpm e2e"],
  ["unit", "units", "pnpm test"],
])("every part of the %s tests has a machine", (_kind, name, command) => {
  const job = jobs.get(name) ?? "";
  const parts = job.match(/part: \[(.+)\]/)?.[1]?.split(", ") ?? [];
  expect(parts).toEqual(parts.map((_, i) => String(i + 1)));
  expect(job).toContain(`${command} --shard=\${{ matrix.part }}/${parts.length}\n`);
});
