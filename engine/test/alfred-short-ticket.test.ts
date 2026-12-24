// The short ticket: the schema Alfred writes by and the issue form ask for the same few sections, and a
// ticket in that shape is filed, routed and read by the rest of the engine.
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { type AlfredWorld, alfredWorld, REPO } from "../../test-support/alfred-world.ts";
import { TYPES } from "../src/alfred/answer.ts";
import { rulesPath } from "../src/alfred/rules.ts";
import { namedTests } from "../src/conductor/named-tests.ts";
import { pstackSection } from "../src/conductor/playbooks.ts";
import { cantBeUndone } from "../src/conductor/risk.ts";
import { ticketLabels } from "../src/gh.ts";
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

it("a ticket that only the user's Mac can do says so where it says what it waits for", async () => {
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  const form = await readFile(join(root, ".github/ISSUE_TEMPLATE/ticket.yml"), "utf8");
  expect(schema).toMatch(/### Depends on\n<[^>]*"needs the Mac: <what for>"/);
  expect(form).toMatch(/label: Depends on\n +description: .*"needs the Mac: <what for>"/);
});

it("its type is a label that picks the playbook, one of the schema's, and he must give one", async () => {
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  expect(schema).toContain(`\ntype: <${TYPES.join(" | ")}>\n`);
  expect(schema).toContain("Research: the report, in `research_notes/`");
  const body = await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8");
  const answer = (type?: string) => ({
    answer: { say: "One ticket.", question: null, drafts: [{ title: "Look into it", type, body }] },
  });
  a = await alfredWorld([answer(), answer("research")]);
  expect(await a.say("look into it")).toMatchObject({ phase: "drafted" });
  expect((await a.claudeCalls())[1]?.stdin).toContain('draft 1 has no "type"');
  await a.fileIt();
  const [filed] = (await a.github()).issues;
  const label = filed?.labels.find((one) => one.startsWith("type:"));
  expect(label).toBe("type:research");
  const { type } = ticketLabels((filed?.labels ?? []).map((name) => ({ name })));
  expect(pstackSection({ type, dir: "/pstack" })).toContain("which is labelled research.");
});

it("a ticket names the existing tests it changes, and one that isn't there is refused", async () => {
  const form = await readFile(join(root, ".github/ISSUE_TEMPLATE/ticket.yml"), "utf8");
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  expect(schema).toContain("\n**Changes tests:** `<path from the repo's root>`: <why");
  expect(form).toContain('"**Changes tests:** `<path>`: <why>');
  const usual = await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8");
  expect(usual).not.toMatch(/changes tests/i);
  const answer = (path: string) => {
    const line = `Can be undone.\n**Changes tests:** \`${path}\`: the title ends with a number`;
    const body = usual.replace("Can be undone.", line);
    return {
      answer: {
        ...{ say: "One ticket.", question: null },
        drafts: [{ title: "Count in the title", type: "feature", body }],
      },
    };
  };
  const there = "e2e/title.spec.ts";
  a = await alfredWorld([answer("e2e/titel.spec.ts"), answer(there)], { files: [there] });
  expect(await a.say("count in the title")).toMatchObject({ phase: "drafted" });
  const [first, second] = await a.claudeCalls();
  expect(second?.stdin).toContain("isn't on the default branch: e2e/titel.spec.ts");
  expect(first?.args.join("\n")).toContain(
    "each existing test it\n    changes and why, then any pushback",
  );
  await a.fileIt();
  const [filed] = (await a.github()).issues;
  expect(namedTests(filed?.body)).toEqual([there]);

  await a.answer([answer(there)]);
  await a.setGithub({ refuse: "api repos/{owner}/{repo}/contents" });
  const failed = await a.say("count in the title");
  expect(failed.error).toBe("Alfred couldn't read the repo's files from GitHub. Try again.");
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
      answer: {
        say: "One ticket.",
        question: null,
        drafts: [{ title: "Delete old rows", type: "feature", body }],
      },
    },
  ]);
  await a.say("delete the old rows");
  await a.fileIt();
  const [filed] = (await a.github()).issues;
  expect(filed?.body).toMatch(/^\*\*Door:\*\* one-way: old rows are deleted\.$/m);
  // The engine's own check reads the one as final, and the usual ticket as not.
  const judged = (pr: number, text = "") =>
    a?.store((store) =>
      cantBeUndone(store, { repo: REPO, pr }, { tickets: [text], body: "", files: [] }),
    );
  expect(judged(1, filed?.body)).toBe("its ticket says so");
  expect(judged(2, usual)).toBeNull();
});

it("a short ticket is filed, routed, and read with its goal, reasons and checks", async () => {
  const body = (
    await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8")
  ).trim();
  const draft = { title: "Show how many tickets wait in the title", type: "feature", body };
  a = await alfredWorld([{ answer: { say: "One ticket.", question: null, drafts: [draft] } }]);
  expect(await a.say("show what waits in the title")).toMatchObject({ phase: "drafted" });
  expect((await a.fileIt()).now).toMatchObject({ phase: "filed", filed: [41], error: null });

  const [filed] = (await a.github()).issues;
  expect(filed?.labels).toEqual([
    ...["type:feature", "risk:medium", "complexity:low", "size:S", "status:triage"],
  ]);
  expect(filed?.body).not.toMatch(/type/i);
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

it("what a call settled is on its ticket for good: answers, words, big decisions and why, guesses", async () => {
  const schema = await readFile(join(skill, "ticket-schema.md"), "utf8");
  const form = await readFile(join(root, ".github/ISSUE_TEMPLATE/ticket.yml"), "utf8");
  const rules = (await readFile(join(skill, "SKILL.md"), "utf8")).replace(/\s+/g, " ");
  const why = /### Why\n([\s\S]*?)\n### /.exec(schema)?.[1] ?? "";
  const marks = [...why.matchAll(/^(\w[\w ]*): </gm)].map(([, mark]) => mark);
  expect(marks).toEqual(["Words", "Out of scope", "Decided", "Guesses"]);
  expect(form).toContain("what your own words for things mean");
  expect(rules).toContain('goes under "Words", with what they mean by it');
  expect(rules).toContain("a big choice with its reason, a guess marked as one");

  const usual = await readFile(join(import.meta.dirname, "fixtures/ticket-short.md"), "utf8");
  const words = "Words: a stray is a ticket the user filed by hand.";
  const body = usual.replace("Out of scope:", `${words}\nOut of scope:`);
  const draft = { title: "Leave strays out", type: "feature", body };
  a = await alfredWorld([{ answer: { say: "One ticket.", question: null, drafts: [draft] } }]);
  await a.say("leave strays out");
  await a.fileIt();
  const filed = (await a.github()).issues[0]?.body ?? "";
  expect(ticketBrief(filed).reasoning).toContain(words); // what the window shows
  expect(
    reviewTicket({ number: 41, title: "", risk: "low", size: "S", body: filed }).why,
  ).toContain(words);
});
