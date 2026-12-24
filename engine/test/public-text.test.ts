// A PR's title and body as the public may read them: nothing in them leads to this machine or names
// the user's home folder, and what they quote as code stays what it was.
import { beforeEach, describe, expect, it } from "vitest";
import { homeIs } from "../../test-support/home.ts";
import { publicText } from "../src/conductor/public-text.ts";

beforeEach(() => homeIs("/Users/Jo Smith"));

const CLONE = "/Users/Jo Smith/.istack/work/o/r/issue-7-1";
const FENCED = `Before and after:

\`\`\`diff
-[App](http://localhost:3000/)
+[App](http://127.0.0.1:4000/)
\`\`\`
`;

const TABLE = "| a | b | c |\n|---|---|---|\n";

describe("a mention in a PR's text", () => {
  it.each([
    ["thanks @octocat", "thanks @\u200boctocat"],
    ["@octo-org/core: look", "@\u200bocto-org/core: look"],
    ["(@a), /@b and _@c_", "(@\u200ba), /@\u200bb and _@\u200bc_"],
    ["&#64;a &#x40;b &commat;c", "&#64;\u200ba &#x40;\u200bb &commat;\u200bc"],
    ["[@a](https://example.test/x)", "[@\u200ba](https://example.test/x)"],
    ["a `code` then @a `@b`", "a `code` then @\u200ba `@b`"],
    // No address, whatever it looks like.
    ["xhttps://a.test/@b", "xhttps://a.test/@\u200bb"],
    ["`curl https://a.test/x`/@b", "`curl https://a.test/x`/@\u200bb"],
    ["[bot]@octocat", "[bot]@\u200boctocat"],
  ])("%s messages nobody", (text, wanted) => {
    expect(publicText(text, CLONE)).toBe(wanted);
    expect(publicText(wanted, CLONE)).toBe(wanted);
  });

  it.each([
    ["an email address", "write to a.b@example.test"],
    ["code", "`@types/node` and\n\n```ts\n@decorated\nclass A {}\n```\n"],
    ["a web address", "[it](https://example.test/@a/b) and https://example.test/@a"],
    ["an @ alone", "a @ b @"],
    ["a link's address", "[it](node_modules/@types/node) and ![shot](docs/@a.png)"],
    ["an address with no scheme", "www.example.test/@a"],
    ["a bot's email", "By a[bot] <1+a[bot]@users.noreply.github.com>"],
  ])("isn't %s, which stays as it was beside one", (_, text) => {
    expect(publicText(`${text}\n\n@octocat`, CLONE)).toBe(`${text}\n\n@\u200boctocat`);
  });
});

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
    ["see [the decision\nlog](/private/tmp/x/y.tsv) there", "see the decision\nlog there"],
    ["> see [the\n> log](/tmp/x) there", "> see the\n> log there"],
    ["[a [b] c](/tmp/x) done", "a [b] c done"],
    ["[one](https://a.test/) [two](/tmp/x) done", "[one](https://a.test/) two done"],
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
    ["code that goes on with a flag", "Ran `foo\n--bar [a](/tmp/x)` then."],
    ["code that goes on with a pipe", "Ran `foo\n| wc | [a](/tmp/x)` then."],
    ["code that goes on in a quote", "> Ran `foo\n> [a](/tmp/x)` then."],
    ["code set off", "So:\n\n    [App](http://localhost:3000/)\n\n\t[a](/tmp/x)\n\nend"],
    ["a fence with a quoted one in it", "```md\n> ```\n[a](/tmp/x)\n```\n"],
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
    [
      "between backticks of two cells",
      `${TABLE}| \` | [a](/tmp/x) | \` |`,
      `${TABLE}| \` | a | \` |`,
    ],
    [
      "after code that goes on with a flag",
      "`a\n--b` then `c` [a](/tmp/x) `d`",
      "`a\n--b` then `c` a `d`",
    ],
    ["after a quote that leaves a fence open", "> ```\n> x\n\n[a](/tmp/x)", "> ```\n> x\n\na"],
    ["further in, in a list", "- one\n\n    [a](/tmp/x)\n", "- one\n\n    a\n"],
    ["further in, in a paragraph", "one\n    [a](/tmp/x)\n", "one\n    a\n"],
    [
      "after a list",
      "- one\n\ntwo\n\n    [b](/tmp/x)\n\n[a](/tmp/x)",
      "- one\n\ntwo\n\n    [b](/tmp/x)\n\na",
    ],
  ])("still loses a link %s", (_, text, wanted) => {
    expect(publicText(text, CLONE)).toBe(wanted);
  });

  it.each(["[a](/tmp/", "`` ` ", "[", "[a](/tmp/x(", "``` ", "[[a]", "[a\n", "> ", "| "])(
    "is made public quickly when it is made to be slow: %j",
    (piece) => {
      const start = performance.now();
      const made = publicText(`${piece.repeat(65_536 / piece.length)}\n\n[last](/tmp/x)`, CLONE);
      expect(performance.now() - start).toBeLessThan(1_000);
      expect(made.endsWith("\n\nlast")).toBe(true);
    },
  );
});
