import { describe, expect, it } from "vitest";
import { attemptResult } from "../../test-support/bench-fixtures.ts";
import { grade } from "../src/bench/grade.ts";

describe("benchmark grader", () => {
  it("resolves an attempt when the hidden tests and suite pass, the guard is clean and the reviewer says ship", () => {
    expect(grade(attemptResult())).toBe(true);
  });

  it("does not resolve it when the hidden tests fail", () => {
    expect(grade(attemptResult({ hidden_tests: "fail" }))).toBe(false);
  });

  it("does not resolve it when the existing suite fails", () => {
    expect(grade(attemptResult({ suite: "fail" }))).toBe(false);
  });

  it("does not resolve it when the test guard flags an existing test edited or deleted", () => {
    expect(grade(attemptResult({ guard: "fail" }))).toBe(false);
  });

  it.each(["fix", "unknown"] as const)(
    "does not resolve it when the reviewer says %s",
    (verdict) => {
      expect(grade(attemptResult({ verdict }))).toBe(false);
    },
  );

  it("does not resolve a void attempt, whose transcript named the fix", () => {
    expect(grade(attemptResult({ leak: true }))).toBe(false);
  });
});
