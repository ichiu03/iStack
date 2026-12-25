// The part of a pull request's description that holds what its builders dispute, in their own words.
import { describe, expect, it } from "vitest";
import { answer } from "../../test-support/review-world.ts";
import { withDisputes, withoutDisputes } from "../src/conductor/dispute.ts";

describe("the disputes in a pull request's text", () => {
  const KEY = { repo: "octo/demo", number: 7 };
  const review = answer("fix") as never;
  const one = (words: string) => ({ attempt: 2, head: "", at: "", review, words });

  it("are one part at its end, and taken out whole, with no other word of it", () => {
    const first = withDisputes("Mine.\r\n", KEY, [one("No.\n\n## Not a heading")]);
    expect(first).toMatch(/^Mine\.\n\n## Disputed\n.*:\n\n> No\.\n> \n> ## Not a heading\n$/);
    const both = withDisputes(`${first}\nAfter.\n`, KEY, [one("No."), one("No again.")]);
    expect(both.match(/## Disputed/g)).toHaveLength(1);
    expect(withDisputes(both.replaceAll("\n", "\r\n"), KEY, [one("No."), one("No again.")])).toBe(
      both.replaceAll("\n", "\r\n"),
    );
    expect(withoutDisputes(both).split(/\n+/)).toEqual(["Mine.", "After.", ""]);
    expect(withoutDisputes("## Disputed\nMy own.")).toBe("## Disputed\nMy own.");
  });
});
