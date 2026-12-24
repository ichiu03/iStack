// The short ticket: the schema Alfred writes by and the issue form ask for the same few sections, and a
// ticket in that shape is filed, routed and read by the rest of the engine.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type AlfredWorld, alfredWorld } from "../../test-support/alfred-world.ts";
import { rulesPath } from "../src/alfred/rules.ts";
import { reviewTicket } from "../src/review/gather.ts";
import { ticketBrief } from "../src/review/markdown.ts";

const root = resolve(import.meta.dirname, "../..");
const skill = rulesPath(import.meta.dirname);
const SECTIONS = [
  ...["Goal", "Why", "Done criteria", "Risk", "Risk reason"],
  ...["Depends on", "Size", "Complexity"],
];

let a: AlfredWorld | undefined;
afterEach(async () => {
  await a?.close();
  a = undefined;
});

it("the schema and the issue form ask for the same few sections, and no others", async () => {
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  const form = await readFile(join(root, ".github/ISSUE_TEMPLATE/ticket.yml"), "utf8");
  const all = (text: string, heading: RegExp) =>
    [...text.matchAll(heading)].map(([, name]) => name);
  expect(all(schema, /^### (.+)$/gm)).toEqual(SECTIONS);
  expect(all(form, /^ {6}label: (.+)$/gm)).toEqual(SECTIONS);
});

it("complexity is one plain sentence per level, the same in the schema and the form", async () => {
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  const form = await readFile(join(root, ".github/ISSUE_TEMPLATE/ticket.yml"), "utf8");
  const levels = [...schema.matchAll(/^- \*\*(low|medium|high):\*\* (.+)$/gm)];
  expect(levels.map(([, level]) => level)).toEqual(["low", "medium", "high"]);
  for (const [, , sentence = ""] of levels) {
    expect(sentence).toMatch(/^[^.]+\.$/);
    expect(form).toContain(`: ${sentence}`);
  }
});

it("a ticket that can't be undone is filed with the one-way line, and no other ticket has it", async () => {
  const form = await readFile(join(root, ".github/ISSUE_TEMPLATE/ticket.yml"), "utf8");
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  const line = schema.match(/^\*\*Door:\*\* one-way: (?=<)/m)?.[0] ?? "none";
  expect(form).toContain(line.trim());
  const usual = await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8");
  expect(usual).not.toMatch(/door/i);
  const body = usual.replace("Can be undone.", `\n${line}old rows are deleted.`);
  a = await alfredWorld([
    {
      answer: { say: "One ticket.", question: null, drafts: [{ title: "Delete old rows", body }] },
    },
  ]);
  await a.say("delete the old rows");
  await a.fileIt();
  // The engine's risk check looks for the line's first words, at the start of a line.
  const [filed] = (await a.github()).issues;
  expect(filed?.body).toMatch(/^\*\*Door:\*\* one-way: old rows are deleted\.$/m);
});

it("a short ticket is filed, routed, and read with its goal, reasons and checks", async () => {
  const body = (
    await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8")
  ).trim();
  const draft = { title: "Show how many tickets wait in the title", body };
  a = await alfredWorld([{ answer: { say: "One ticket.", question: null, drafts: [draft] } }]);
  expect(await a.say("show what waits in the title")).toMatchObject({ phase: "drafted" });
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41], error: null });

  const [filed] = (await a.github()).issues;
  expect(filed?.labels).toEqual(["risk:medium", "complexity:low", "size:S", "status:triage"]);
  const [ticket] = a.store((store) => store.routedTickets());
  expect(ticket).toMatchObject({ state: "awaiting_approval", route: { agent: "claude-code" } });

  const checks = [
    "an e2e test that reads the title",
    "the same e2e test, after the last one is approved",
  ];
  const kept = [/Out of scope: the Dock badge/, /Decided: the number/, /Guesses: failed tickets/];
  const brief = ticketBrief(filed?.body ?? "");
  expect(brief).toMatchObject({ goal: expect.stringContaining('"iStack (3)"'), text: null });
  expect(brief.done.map(({ check }) => check)).toEqual(checks);
  const facts = { number: 41, title: draft.title, risk: "medium", size: "S" };
  const reviewed = reviewTicket({ ...facts, body: filed?.body ?? "" });
  expect(reviewed.criteria).toHaveLength(2);
  for (const part of kept) {
    expect(brief.reasoning).toMatch(part);
    expect(reviewed.why).toMatch(part);
  }
});
