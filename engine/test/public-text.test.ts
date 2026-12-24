// A PR's title and body as the public may read them: nothing in them leads to this machine or names
// the user's home folder, and what they quote as code stays what it was.
import { describe, expect, it, vi } from "vitest";
import { publicText } from "../src/conductor/public-text.ts";

vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: vi.fn(() => "/Users/Jo Smith"),
}));

const CLONE = "/Users/Jo Smith/.istack/work/o/r/issue-7-1";
const FENCED = `Before and after:

\`\`\`diff
-[App](http://localhost:3000/)
+[App](http://127.0.0.1:4000/)
\`\`\`
`;

describe("a PR's text", () => {
  it.each([
    [`see ${CLONE}/src/a.ts:3`, "see src/a.ts:3"],
    ["in /Users/Jo Smith/notes", "in ~/notes"],
    ["[the log](/Users/ann/runs/decisions.tsv)", "the log"],
    ["![a picture](/private/tmp/a.png)", "a picture"],
    ["[it](file:///tmp/x.md) and [app](http://localhost:3000/a)", "it and app"],
    ["[it](<~/a b.md>)", "it"],
    ["[docs](https://example.test/tmp/x) [here](docs/a.md)", null],
  ])("%s becomes public", (text, wanted) => {
    expect(publicText(text, CLONE)).toBe(wanted ?? text);
  });

  it.each([
    ["at file:///Users/Jo%20Smith/.istack/work/o/r/issue-7-1/src/a.ts:3:1", "at src/a.ts:3:1"],
    ["cat /Users/Jo\\ Smith/.istack/work/o/r/issue-7-1/a.md", "cat a.md"],
    ["file:///Users/Jo%20Smith/x and /Users/Jo\\ Smith/y", "~/x and ~/y"],
    ["[it](/Users/Jo%20Smith/x.md)", "it"],
  ])("%s names no home folder, however it is written", (text, wanted) => {
    expect(publicText(text, CLONE)).toBe(wanted);
  });

  it.each([
    ["[shot](/tmp/a (1).png) done", "shot done"],
    ["[shot](</tmp/a (1).png>) done", "shot done"],
    ["[shot](/tmp/a(1.png) done", "shot done"],
    ["[![shot](/tmp/a.png)](/tmp/a.png) done", "shot done"],
    ["[`a[i]`](/tmp/a.ts) done", "`a[i]` done"],
  ])("%s loses the whole link", (text, wanted) => {
    expect(publicText(text, CLONE)).toBe(wanted);
  });

  it.each([
    ["a fence", FENCED],
    ["a fence of tildes in a list", "1. So:\n\n   ~~~md\n   ```\n   [a](/tmp/x)\n   ~~~\n"],
    ["a fence with a deeper one in it", "```\n      ```\n[a](/tmp/x)\n```\n"],
    ["a fence left open", "```\n[a](/tmp/x)\n"],
    ["code in a line", "It was `[a](/tmp/x)` and ``b` [a](/tmp/x)``."],
    ["code over two lines", "It was `so\n[a](/tmp/x)` then."],
    ["code in a table", "| was | is |\n|---|---|\n| `rows[i](/tmp/x)` | `rows[j](/tmp/x)` |\n"],
  ])("keeps what it quotes in %s", (_, text) => {
    expect(publicText(text, CLONE)).toBe(text);
  });

  it("takes the home folder and the clone out of code too", () => {
    const text = `\`\`\`\n${CLONE}/a.ts /Users/Jo Smith/x\n\`\`\`\n\`${CLONE}/b.ts\``;
    expect(publicText(text, CLONE)).toBe("```\na.ts ~/x\n```\n`b.ts`");
  });

  it.each([
    ["after a fence", `${FENCED}[a](/tmp/x)`, `${FENCED}a`],
    ["after a backtick that opens nothing", "a ` b [a](/tmp/x)", "a ` b a"],
    ["after an escaped backtick", "\\` [a](/tmp/x) `b`", "\\` a `b`"],
    ["between backticks of two paragraphs", "a `\n\n[a](/tmp/x) ` b", "a `\n\na ` b"],
    ["between backticks of two items", "- a `\n- [a](/tmp/x) ` b", "- a `\n- a ` b"],
    ["between backticks of two cells", "| ` | [a](/tmp/x) | ` |", "| ` | a | ` |"],
  ])("still loses a link %s", (_, text, wanted) => {
    expect(publicText(text, CLONE)).toBe(wanted);
  });

  it.each(["[a](/tmp/", "`` ` ", "[", "[a](/tmp/x(", "``` "])(
    "is made public quickly when it is made to be slow: %j",
    (piece) => {
      const start = performance.now();
      publicText(piece.repeat(65_536 / piece.length), CLONE);
      expect(performance.now() - start).toBeLessThan(1_000);
    },
  );
});
