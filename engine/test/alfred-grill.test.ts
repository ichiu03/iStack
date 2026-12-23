// Alfred reframes, then grills: what the app's Alfred is told, whether every rule reaches the packaged
// app, and whether the borrowed text keeps its licence.
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type AlfredWorld, alfredWorld, question } from "../../test-support/alfred-world.ts";
import { CAPS } from "../src/alfred/answer.ts";
import { RULE_FILES, rulesPath } from "../src/alfred/rules.ts";

const root = resolve(import.meta.dirname, "../..");
const skill = rulesPath(import.meta.dirname);

let a: AlfredWorld | undefined;
afterEach(async () => {
  await a?.close();
  a = undefined;
});

/** The system prompt the engine gave claude for a first message, on one line. */
async function told(): Promise<string> {
  a = await alfredWorld([{ answer: question("You want X, because Y. Is that right?") }]);
  await a.say("a thing");
  const args = (await a.claudeCalls())[0]?.args ?? [];
  return (args[args.indexOf("--append-system-prompt") + 1] ?? "").replace(/\s+/g, " ");
}

it("he is told to reframe every request, then grill until nothing is open, then draft", async () => {
  const prompt = await told();
  const steps = [
    "Reframe first, then grill, as the rules say.",
    "**Reframe first, always.**",
    "What they didn't mention but should care about",
    "**Then grill until nothing is open.**",
    "one question per turn",
    "Stop when the frontier is empty",
    "Draft only after that",
  ];
  const at = steps.map((step) => prompt.indexOf(step));
  expect(at).not.toContain(-1);
  expect(at).toEqual([...at].sort((one, other) => one - other));
  // The reframe shares the first question's text, so he must be told the length that text may have.
  expect(prompt).toContain(`under ${CAPS.question.toLocaleString("en-US")} characters`);
});

it("nothing he is told still sends a clear request straight to drafts", async () => {
  expect(await told()).not.toMatch(/straight to drafts|no questions|triage: /i);
});

it("every rules file in his folder is read by the engine and shipped in the packaged app", async () => {
  const { build } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const written = (await readdir(skill)).filter((name) => name.endsWith(".md"));
  expect(written).toContain("SKILL.md");
  for (const name of written) {
    expect(RULE_FILES).toContain(name);
    expect(build.files).toContain(`.claude/skills/alfred/${name}`);
  }
});

it("the skills he borrows from are credited, with their licence, in the file that ships", async () => {
  const text = await readFile(join(skill, "SKILL.md"), "utf8");
  for (const kept of [
    "https://github.com/cursor/plugins/blob/main/harness/pstack/claude-code/skills/reframe/SKILL.md",
    "https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md",
    "Copyright (c) 2026 Lauren Tan",
    "Copyright (c) 2026 Matt Pocock",
    "The above copyright notice and this permission notice shall be included in all",
    'THE SOFTWARE IS PROVIDED "AS IS"',
  ]) {
    expect(text).toContain(kept);
  }
});
