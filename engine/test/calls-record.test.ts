// What a call's `open.md` says is open, in the form the skill has it write and in looser ones.
import { describe, expect, it } from "vitest";
import { type Typed, typedIn } from "../src/calls/answers.ts";
import { openJobs } from "../src/calls/record.ts";

const jobs = (file: string) =>
  openJobs(file).map(({ title, questions, notes }) => [title, questions, notes]);

describe("the open questions of open.md", () => {
  it("are the lists under each job's heading", () => {
    const file = `## Dark theme
- Should it follow the Mac's setting? I'd say yes, because
  the other apps do.
- Which screens first?

## Faster search
Waits for a yes.
`;
    expect(jobs(file)).toEqual([
      [
        "Dark theme",
        [
          "Should it follow the Mac's setting? I'd say yes, because the other apps do.",
          "Which screens first?",
        ],
        [],
      ],
      ["Faster search", [], ["Waits for a yes."]],
    ]);
  });

  it.each([
    ["bullets in bullets", "- Dark theme\n  - Which screens?\n- Faster search\n"],
    ["a page heading over them", "# Open\n\n## Dark theme\n1. Which screens?\n## Faster search\n"],
    [
      "ticked ones left in",
      "## Dark theme\n- [x] When?\n- [ ] Which screens?\n## Faster search\n- None\n",
    ],
    ["prose", "## Dark theme\nWhich screens?\n<!-- ask: when? -->\n## Faster search"],
  ])("are read from %s", (_, file) => {
    expect(jobs(file)).toEqual([
      ["Dark theme", ["Which screens?"], []],
      ["Faster search", [], []],
    ]);
  });

  it("have a place when no job is named", () => {
    expect(jobs("- Which screens?\n")).toEqual([["", ["Which screens?"], []]]);
  });

  it.each(["", "\n\n", "Nothing open.\n", "- none\n"])("are none in %j", (file) => {
    expect(openJobs(file)).toEqual([]);
  });

  it("are there when they start like a line that says nothing is open", () => {
    const file = `## Empty state
- Nothing at all when it's empty?
- None, or a short line?
- No questions, or a hint?
- Which font?
- None left.
`;
    const [[, asked] = []] = jobs(file);
    expect(asked).toEqual([
      "Nothing at all when it's empty?",
      "None, or a short line?",
      "No questions, or a hint?",
      "Which font?",
    ]);
  });

  it.each([
    ["a line that goes on and on", `- a\n${" b\n".repeat(300_000)}`],
    ["a long heading over lines like that", `# ${"a".repeat(200_000)}\n${" b\n".repeat(200_000)}`],
    ["a line that is nearly a bullet", `- a\n - ${" ".repeat(100_000)}x\ry`],
  ])("are read quickly from %s", (_, file) => {
    const start = performance.now();
    openJobs(file);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  it("are read quickly from a file made to be slow", () => {
    const file = `## ${"[".repeat(50_000)}\n- ${"? ".repeat(50_000)}\n${"<!--".repeat(20_000)}`;
    const start = performance.now();
    openJobs(file);
    expect(performance.now() - start).toBeLessThan(1_000);
  });
});

describe("the entries of answers.md", () => {
  const typed: Typed = {
    id: "0a1b2c3d",
    job: "Dark theme",
    question: "Which?",
    text: "All\nof them",
  };
  const whole = `
## 0a1b2c3d 2026-12-24T05:00:00.000Z
Job: Dark theme
Question: Which?
> All
> of them
End 0a1b2c3d
`;

  it("are read once whole, and never while half written", () => {
    expect(typedIn(whole)).toEqual([typed]);
    for (let end = 0; end < whole.length - 1; end++)
      expect(typedIn(whole.slice(0, end))).toEqual([]);
  });

  it("are read after one that a crash cut short", () => {
    for (const cut of [20, 60, 80, whole.length - 4])
      expect(typedIn(whole.slice(0, cut) + whole)).toEqual([typed]);
  });
});
