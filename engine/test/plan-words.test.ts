// What the user reads of a plan is all its agent wrote: nothing vanishes from it without a word, whatever
// markdown it is in, and nothing in it is an address, a path or a login.
import { describe, expect, it } from "vitest";
import { planWords } from "../src/conductor/agent-words.ts";

const CLONE = "/runs/7/clone";
const plan = (text: string) => planWords(text, CLONE);
const whole = (changes: string, rest = "") =>
  `## What will change\n${changes}\n\n## What could break\nNothing.\n\n## How it will be proven\nYou see it.\n${rest}`;

describe("a plan", () => {
  it.each([
    [
      "a sub-heading",
      "### This deletes every user's saved login",
      "This deletes every user's saved login",
    ],
    [
      "a quote",
      "> This deletes every\n> user's saved login.",
      "This deletes every user's saved login.",
    ],
    ["a quote's list", "> - It deletes logins.", "It deletes logins."],
    ["a table", "| What | Lost |\n| --- | :-: |\n| Logins | All |", "Logins, All"],
    ["a heading by its underline", "It deletes logins\n---", "It deletes logins"],
    ["a line of marks with words", "=== It deletes logins ===", "=== It deletes logins ==="],
    ["words set in by spaces", "One.\n\n    It deletes logins.", "It deletes logins."],
  ])("keeps the words of %s", (_, text, said) => {
    const words = plan(whole(text));
    expect(words?.changes).toContain(said);
    expect(words?.whole).toBeUndefined();
  });

  it("keeps each of a sub-heading, what is under it and what came before as its own line", () => {
    const words = plan(whole("One thing.\n### Then\nAnother.\n- A third"));
    expect(words?.changes).toEqual(["One thing.", "Then", "Another.", "A third"]);
  });

  it("keeps what is under no heading of its own, where it was written", () => {
    const words = plan(
      `# Plan\n# For #7\nLogins go first.\n\n${whole("Then this.", "\n## Also\nIt costs money.")}`,
    );
    expect(words?.changes).toEqual(["For #7", "Logins go first.", "Then this."]);
    expect(words?.proof).toEqual(["You see it.", "Also", "It costs money."]);
  });

  it.each([
    "# what will CHANGE:",
    "### What will change",
    "**What will change**",
    "## What will change? ##",
  ])("knows its part by the heading %s", (heading) => {
    const words = plan(`${heading}\nThis.\n\n## WHAT COULD BREAK.\nThat.\n`);
    expect(words).toEqual({ changes: ["This."], breaks: ["That."], proof: [] });
  });

  it.each([
    ["code", "It runs this:\n```\ndelete_logins\n```"],
    ["code that never ends", "It runs this:\n~~~\ndelete_logins"],
    ["a comment", "It is small. <!-- It deletes logins. -->"],
    ["a picture", "It looks so: ![It deletes logins](a.png)"],
    ["words that look like a tag", "It is small. <deletes every login>"],
    ["what a tag says", 'It is small. <b title="It deletes logins">Fine</b>'],
    ["what a link says besides its words", "It is [small](It deletes logins)."],
    ["a long paragraph", "It is small. ".repeat(100)],
    ["a long list", "- One more.\n".repeat(60)],
  ])("is there to read whole when its parts leave out %s", (_, text) => {
    expect(plan(whole(text))?.whole).toBe(whole(text).trim());
  });

  it("holds all of a plan with plain tags and links in it", () => {
    const words = plan(whole("It is <b>small</b>, as [the notes](https://a.example/b) say.<br>"));
    expect(words?.changes).toEqual(["It is small, as the notes say."]);
    expect(words?.whole).toBeUndefined();
  });

  it("is none without a word in it", () => {
    expect(plan("## What will change\n\n---\n")).toBeNull();
  });

  it.each([
    ["an address", "See ht**tps**://evil.example/login now.", /evil|:\/\//],
    ["an address in a code span", "See `https`://evil.example/login now.", /evil|:\/\//],
    ["a path", "See engine/s**rc**/store.ts now.", /\//],
    ["a login", "Ask @oct**ocat** now.", /octocat/],
  ])("holds no %s, also when markup hid it", (_, text, hidden) => {
    const [said] = plan(whole(text))?.changes ?? [];
    expect(said).toMatch(/now\.$/);
    expect(said).not.toMatch(hidden);
  });
});
