// What a pull request's own description says it changed, as the evidence page gives it to the window:
// a sentence or two of plain text, or nothing.
import { describe, expect, it } from "vitest";
import { greenWorld, PR_REPO, prFakeGh } from "../../test-support/pr-fake.ts";
import { doneCheck } from "../src/review/done-check.ts";
import { readFacts } from "../src/review/facts.ts";

async function changed(body: string) {
  const world = greenWorld();
  world.pr.body = body;
  const gh = prFakeGh(() => world);
  return doneCheck(await readFacts(gh, PR_REPO, 5)).pr.changed;
}
const why = (text: string) => changed(`## What and why\n${text}\n\n## Test changes\nNone.\n`);

describe("what a pull request says it changed", () => {
  it("is its first two sentences, without the ticket it closes", async () => {
    expect(await why("Closes #7.\n\nThe list opens where\nyou left it. It is kept. More.")).toBe(
      "The list opens where you left it. It is kept.",
    );
    expect(await why("Closes #7\nThe list opens. Fixes #8, #9.")).toBe("The list opens.");
    expect(await why("Fixes #7 by reading v1.2 of a.b once.")).toMatch(/^Fixes #7 by .* once\.$/);
  });

  it("comes from the section that says so, by either name", async () => {
    expect(await changed("Hello.\n\n## Summary\nIt opens.\n\n## Evidence\nIt ran.")).toBe(
      "It opens.",
    );
    expect(await changed("It opens.\n\n## Evidence\nIt ran.")).toBeNull();
    expect(await changed("")).toBeNull();
    expect(await why("Closes #7.")).toBeNull();
    expect(await why("<!-- One or two lines on what this PR changes. -->")).toBeNull();
  });

  it("skips code, tables, headings, pictures and what only leads in to a list", async () => {
    const skipped = [
      "```ts\nconst a = 1;\n```",
      "    const b = 2;",
      "| Before | After |\n| --- | --- |\n| slow | fast |",
      "### How",
      "![the window](https://example.test/a.png)",
      "[![CI](https://example.test/b.svg)](https://example.test/ci)",
      "> someone said",
      "---",
      "Three things:",
    ].join("\n\n");
    expect(await why(`${skipped}\n\n- The bar grows\n- It shrinks`)).toBe("The bar grows.");
    expect(await why("1. The bar grows.\n   ```ts\n   const a = 1;\n   ```")).toBe(
      "The bar grows.",
    );
  });

  it("is text alone: no markdown, markup or link", async () => {
    const marked =
      "**The** _bar_ grows with `field_sizing` in `<textarea>`, see [the *docs*](https://evil.test/x)" +
      " or https://evil.test/y.<img src=x onerror=alert(1)> ~~Not~~ \\*this\\* 2 * 3\u202e.";
    expect(await why(marked)).toBe(
      "The bar grows with field_sizing in <textarea>, see the docs or (link). Not *this* 2 * 3 .",
    );
    expect(await why("<script>alert(1)</script> [go](javascript:alert)")).toBe("alert(1) go.");
  });

  it("knows a sentence's end", async () => {
    expect(await why("It opens (at last). iStack keeps it, e.g. for a day! Or two.")).toBe(
      "It opens (at last). iStack keeps it, e.g. for a day!",
    );
  });

  it("ends at a sentence's end, and is left out when even the first is too long", async () => {
    const long = `${"word ".repeat(70)}end.`;
    expect(await why(`It opens. ${long}`)).toBe("It opens.");
    expect(await why(long)).toBeNull();
  });

  it("isn't held up by a hostile description", async () => {
    for (const one of ["*a ", "[a](", "`", "<a ", "![", "_a", "Closes #1, "]) {
      await why(one.repeat(60_000 / one.length));
      await why(one.trim().repeat(60_000 / one.length));
    } // in time for the test to end
  });

  it("isn't held up by ticket numbers run together", async () => {
    // Nine are enough: were each split every way there is, this would take far longer than a test
    // may, and more of them would never end.
    const run = "#111111111".repeat(9);
    expect(await why(`Closes ${run} x`)).toBe(`Closes ${run} x.`);
  });

  it("leaves out each ticket it closes, however they are listed", async () => {
    for (const refs of ["#7, #8 and a/b#9", "#7, #8, and #9", "my-org/my.repo#7 and #8"]) {
      expect(await why(`Closes ${refs}. Adds a bar.`)).toBe("Adds a bar.");
      expect(await why(`Closes ${refs}\nThe bar grows.`)).toBe("The bar grows.");
    }
  });
});
