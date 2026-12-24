// The user's yes to a ticket covers the existing tests it names as changing, and no others: the line is
// read as Alfred's script checks it, the worker is told it, and a finished PR is held to it, by the text
// they approved (named-tests.ts and okayed-tests.ts in engine/src/conductor).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  type MergeWorld,
  MINUTE,
  mergeWorld,
  NEEDS_LABEL,
} from "../../test-support/merge-world.ts";
import { TICKET, TICKET_BODY } from "../../test-support/review-world.ts";
import type { Attempt } from "../src/api.ts";
import { buildBrief } from "../src/conductor/brief.ts";
import { namedTests } from "../src/conductor/named-tests.ts";
import { guardedPaths } from "../src/conductor/okayed-tests.ts";

const A = "engine/test/a.test.ts";
const B = "e2e/b.spec.ts";
const WORKFLOW = ".github/workflows/w.yml";
const ONE = `**Changes tests:** \`${A}\`: it counts now`;
const BOTH = `${ONE}; \`${B}\`: the button moved`;
/** A ticket with this under Risk reason. */
const ticket = (reason: string) =>
  `### Risk\nlow\n\n### Risk reason\nDocs. Can be undone.\n${reason}\n\n### Complexity\nlow\n\n### Size\nS\n`;

describe("the ticket's line", () => {
  const dir = mkdtempSync(join(tmpdir(), "okayed-"));
  afterAll(() => rmSync(dir, { recursive: true }));

  /** Whether Alfred's script takes a ticket for filing, every path it asks for being there. */
  function taken(body: string): boolean {
    const gh = `#!/bin/sh\n[ "$1" = api ] && echo file || echo type:docs\n`;
    writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
    writeFileSync(join(dir, "01-a.md"), `---\ntitle: A\ntype: docs\n---\n${body}`);
    const script = join(import.meta.dirname, "../../.claude/skills/alfred/file-drafts.sh");
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` };
    try {
      const args = [script, dir, "--create-labels"];
      return execFileSync("bash", args, { env, stdio: "pipe" }).includes("would file");
    } catch (error) {
      expect(String((error as { stderr: Buffer }).stderr)).toContain(
        'with every test in it and "; " between them: `path`: why; `path`: why',
      );
      return false;
    }
  }

  it.each([
    ["one", ONE, [A]],
    ["two", BOTH, [A, B]],
    ["two, wrapped", BOTH.replace("; ", ";\n").replace(": the", ":\nthe"), [A, B]],
    ["before another line", `${ONE}\n**Door:** one-way: old \`${B}\` rows`, [A]],
    ["with a test only its reason mentions", `${ONE}, as \`${B}\` does`, [A]],
    ["with one mentioned after it", `${ONE}\n\nThe same as \`${B}\`, and/or a colon: this.`, [A]],
  ])("names %s", (_, reason, paths) => {
    expect(namedTests(ticket(reason))).toEqual(paths);
    expect(taken(ticket(reason))).toBe(true);
  });

  it.each([
    ["has no reason", `**Changes tests:** \`${A}\``],
    ["has one without a reason", `${ONE}; \`${B}\``],
    ["names none", "**Changes tests:** none"],
    ["has a path in no code marks", `**Changes tests:** ${A}: it counts`],
    ["has a path that isn't from the root", `**Changes tests:** \`./${A}\`: it counts`],
    ["has a path through a parent", "**Changes tests:** `src/../a.test.ts`: it counts"],
    ["has a path from the disk's root", `**Changes tests:** \`/${A}\`: it counts`],
    ["is there twice", `${ONE}\n${ONE.replace(A, B)}`],
    ["is marked another way", ONE.replace(":**", "**:")],
    ["is in a list", `- ${ONE}`],
    ["is in a code block", `\`\`\`\n${ONE}\n\`\`\``],
    ["has a comma before the second", BOTH.replace("; ", ", ")],
    ['has "and" before the second', BOTH.replace("; ", " and ")],
    ["has a new line before the second", BOTH.replace("; ", "\n")],
    ['has a ";" with no space before the second', BOTH.replace("; ", ";")],
    [
      "has a space before the second's colon",
      BOTH.replace("; ", ", ").replace(`${B}\`:`, `${B}\` :`),
    ],
    ["has the second in no code marks", BOTH.replace(`; \`${B}\``, `; ${B}`)],
    ["has the second in a list below it", BOTH.replace("; ", "\n- ")],
    ["has the second after an empty line", BOTH.replace("; ", "\n\n")],
    ["is elsewhere", `\n### Why\n${ONE}`],
  ])("names nothing, and Alfred can't file it, when it %s", (_, reason) => {
    expect(namedTests(ticket(reason))).toEqual([]);
    expect(taken(ticket(reason))).toBe(false);
  });

  it("isn't on a ticket that changes none, hidden in a comment, or on one never kept", () => {
    for (const none of [ticket(""), ticket(`<!-- ${ONE}\n${ONE} -->`)]) {
      expect(namedTests(none)).toEqual([]);
      expect(taken(none)).toBe(true);
    }
    expect(namedTests(null)).toEqual([]);
  });
});

describe("the worker's brief", () => {
  const attempt = { repo: FAKE_REPO, number: 7, log: "/runs/7.log", minutes: 1, usd_budget: 1 };
  const brief = (body: string) =>
    buildBrief({
      ...{ attempt: attempt as Attempt, title: "T", body, agents: null },
      ...{ hardMultiplier: 1, scripts: [] },
    })
      .split("## The ticket")[0]
      ?.replace(/\s+/g, " ");

  it("lists the tests it may change, and keeps every other as it is", () => {
    const said = brief(ticket(BOTH));
    expect(said).toContain(`okayed changing only \`${A}\`, \`${B}\`, for the reason`);
    expect(said).toContain("Every other one stays as it is: don't edit, rename or delete it.");
  });

  it("keeps every one as it is when the ticket names none", () => {
    const said = brief(ticket(""));
    expect(said).toContain("names none to change, so every one stays as it is");
  });
});

it("counts what the guard protects, each name of a rename by itself", () => {
  const files = [
    { status: "added", filename: "engine/test/new.test.ts" },
    { status: "modified", filename: "engine/src/a.ts" },
    { status: "renamed", previous_filename: A, filename: "engine/test/z.test.ts" },
    { status: "renamed", previous_filename: B, filename: ".github/workflows/b.yml" },
    { status: "renamed", previous_filename: "a.yml", filename: ".github/workflows/a.yml" },
    { status: "removed", filename: "test-support/helpers.ts" },
  ];
  expect(guardedPaths(files)).toEqual([
    ...[A, B, ".github/workflows/b.yml", ".github/workflows/a.yml", "test-support/helpers.ts"],
  ]);
});

describe("a finished PR", { timeout: 60_000 }, () => {
  let m: MergeWorld;
  beforeEach(async () => {
    m = await mergeWorld();
    Object.assign(m.w.runner.deps, { gh: m.gh }); // so the review watch asks this GitHub too
    m.wantLabel();
  });
  afterEach(() => m.close());

  const LABEL = "so it waits for your tests-approved label";
  const OTHER = "which you didn't okay on its ticket and only you may approve";

  /** The user approves the ticket with `reason` on it; GitHub has `now` of it since. */
  function approved(reason: string, now = reason) {
    const body = (text: string) => `${TICKET_BODY}\n${ticket(text)}`;
    m.w.inStore((store) => {
      store.setBody(FAKE_REPO, TICKET, body(reason));
      store.approveBody(FAKE_REPO, TICKET);
      store.setBody(FAKE_REPO, TICKET, body(now));
    });
    m.w.github.issue.body = body(now);
  }
  type Changed = [status: string, filename: string, previous_filename?: string];
  /** Has it reviewed with these files, and answers why it isn't merged. */
  async function why(...files: Changed[]) {
    m.github.files = files.map(([status, filename, previous_filename]) => ({
      ...{ status, filename, previous_filename },
    }));
    await m.w.review();
    await m.set("on");
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.asked()).toEqual([]);
    return m.row()?.why;
  }
  const seen = async () => (await m.w.board()).tickets.find((one) => one.number === TICKET)?.run;

  it("that changes only the tests they okayed says so, everywhere, and still waits for the label", async () => {
    approved(BOTH);
    const okayed = `it changes only existing tests you okayed on its ticket (${A}, ${B})`;
    expect(await why(["modified", A], ["removed", B], ["added", "c.md"])).toBe(
      `${okayed}, ${LABEL}`,
    );
    expect(await seen()).toMatchObject({
      merge_wait: `${okayed}, ${LABEL}`,
      review: { notes: expect.arrayContaining([okayed]) },
    });
    expect((await m.catchUp()).waiting).toMatchObject([
      { for: "label", not_merged: `Not merged: ${okayed}, ${LABEL}.` },
    ]);
    // Their label is what lets it go, as before.
    const label = { name: "tests-approved" };
    m.github.view.labels = [label];
    const at = "2026-12-22T00:00:00Z";
    m.github.events = [{ event: "labeled", label, actor: { type: "User" }, created_at: at }];
    m.github.guard = { ...NEEDS_LABEL, state: "success" };
    m.pass(5 * MINUTE);
    await m.merges.poll();
    expect(m.state()).toBe("merged");
  });

  const old = "medium: any test change";
  it.each<[string, string, Changed, string]>([
    ["deletes one they didn't name", ONE, ["removed", B], B],
    ["changes one they didn't name", ONE, ["modified", B], B],
    ["renames one they didn't name", ONE, ["renamed", "e2e/c.spec.ts", B], B],
    ["makes a workflow of one they named", BOTH, ["renamed", WORKFLOW, B], WORKFLOW],
    ["changes a check they didn't name", ONE, ["modified", "package.json"], "package.json"],
    ["is of an old ticket with no such line", old, ["removed", B], `${A}, ${B}`],
  ])("that %s waits, and names it", async (_, reason, file, named) => {
    approved(reason);
    expect(await why(["modified", A], file)).toBe(`it changes ${named}, ${OTHER}, ${LABEL}`);
    expect((await seen())?.review?.notes).toContain(`it changes ${named}, ${OTHER}`);
  });

  it("goes by the ticket they approved, not a later edit of it, nor what the PR says", async () => {
    approved(ONE, BOTH);
    m.w.github.pr.body += `\n${ticket(BOTH)}`;
    expect(await why(["modified", A], ["modified", B])).toBe(`it changes ${B}, ${OTHER}, ${LABEL}`);
    expect((await seen())?.review?.notes).toContain(`it changes ${B}, ${OTHER}`);
  });

  it("isn't said to change only okayed tests when GitHub cuts its list of files short", async () => {
    approved(ONE);
    const rest = Array.from({ length: 2999 }, (_, i): Changed => ["added", `docs/${i}.md`]);
    await why(["modified", A], ...rest);
    const { review } = (await seen()) ?? {};
    expect(review?.verdict).toBe("ship"); // the done check has said all it had to
    expect(review?.notes.filter((note) => note.includes("okay"))).toEqual([]);
  });

  it("says nothing of okayed when the guard asks and GitHub lists no test", async () => {
    approved(ONE);
    expect(await why(["modified", "a.md"])).toBe(`it changes existing tests, ${LABEL}`);
  });
});
