// Reading tickets and PR bodies as they really are: fixtures are issue #52 and PRs #56 and #35,
// copied from GitHub.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  matchRows,
  parseCriteria,
  parseGoal,
  proofRefs,
  proofRows,
  testChanges,
} from "../src/review/markdown.ts";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const ticket = fixture("ticket-52.md");
const pr56 = fixture("pr-56.md");

describe("a ticket's done criteria", () => {
  it("are read from a real ticket body, numbered, each with its check, wrapped lines joined", () => {
    expect(parseCriteria(ticket)).toEqual([
      {
        id: "C1",
        text: "The cause is shown with evidence: a reproduction through the real code path that fails reliably before the fix.",
        check: "the reproduction, run before and after.",
      },
      {
        id: "C2",
        text: "The fix removes the cause with the smallest change, and says why.",
        check: "the reproduction passes after the fix.",
      },
      {
        id: "C3",
        text: "`pnpm e2e` passes 3 times in a row locally under normal machine load; `pnpm test`, `pnpm lint` and `pnpm dupes` pass; CI `check` is green.",
        check: "the runs and the PR's CI.",
      },
    ]);
  });

  it("read the same from the issue form's CRLF line endings", () => {
    expect(parseCriteria(ticket.replace(/\n/g, "\r\n"))).toEqual(parseCriteria(ticket));
  });

  it("stop at the next section, keep ticked boxes, and allow a criterion with no check", () => {
    const body =
      "### Done criteria\n- [x] Done already.\n- [ ] No check here\n\n### Scope\n- [ ] not a criterion\n";
    expect(parseCriteria(body)).toEqual([
      { id: "C1", text: "Done already.", check: null },
      { id: "C2", text: "No check here", check: null },
    ]);
  });

  it("are none when the section is missing, or only holds the form's hint comment", () => {
    expect(parseCriteria("### Goal\nx\n")).toEqual([]);
    expect(parseCriteria("### Done criteria\n<!-- - [ ] hint -->\n### Scope\n")).toEqual([]);
  });

  it("skip a template's hint comment over several lines, and one left open to the end", () => {
    const body =
      "### Done criteria\n<!--\n- [ ] a hint\n-->\n- [ ] Real one.\n<!-- open\n- [ ] hidden\n";
    expect(parseCriteria(body)).toEqual([{ id: "C1", text: "Real one.", check: null }]);
  });

  it("come with the ticket's goal", () => {
    expect(parseGoal(ticket)).toMatch(/^The e2e suite no longer fails at random .* removed\.$/);
  });
});

describe("a PR body's proof rows", () => {
  it("are its top-level items, sub-items joined on", () => {
    const rows = proofRows(pr56);
    expect(rows).toHaveLength(4);
    expect(rows[1]).toMatch(
      /^\*\*The fix removes the cause\.\*\* Pass\. - `app\/test\/free-port\.test\.ts`/,
    );
  });

  it("are a table's body rows when the section has a table", () => {
    const rows = proofRows(fixture("pr-35.md"));
    expect(rows).toHaveLength(4);
    expect(rows[3]).toBe(
      "`pnpm test`, `pnpm lint`, `pnpm dupes` pass | All three pass locally | n/a",
    );
  });

  it("name test files, screenshots and code spans", () => {
    expect(
      proofRefs(
        "`app/test/a.test.ts` and e2e/b.spec.ts, `test-x.sh`, shot `ui/c.png`, CI `pnpm e2e`",
      ),
    ).toEqual({
      tests: ["app/test/a.test.ts", "e2e/b.spec.ts", "test-x.sh"],
      screenshots: ["ui/c.png"],
      spans: ["pnpm e2e"],
    });
  });

  // A search that backtracks takes minutes on this (quadratic: 15 s for 20,000 characters); the
  // bounded one takes milliseconds. It runs synchronously, so a test timeout can't cut it short:
  // the test times it instead, with a wide margin for a loaded machine.
  it("are found in a long run of text without backtracking", () => {
    const row = `${"x".repeat(50_000)} \`a.test.ts\` ${"y/".repeat(5_000)}z.png`;
    const start = performance.now();
    expect(proofRefs(row).tests).toEqual(["a.test.ts"]);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("are matched to criteria by their numbers when any row has one, else by order", () => {
    const criteria = parseCriteria(ticket);
    expect(matchRows(criteria, ["C2: x", "C1 and C3: y"])).toEqual({
      byId: true,
      claims: new Map([
        ["C1", "C1 and C3: y"],
        ["C2", "C2: x"],
        ["C3", "C1 and C3: y"],
      ]),
    });
    expect(matchRows(criteria, ["a", "b"])).toEqual({
      byId: false,
      claims: new Map([
        ["C1", "a"],
        ["C2", "b"],
      ]),
    });
  });

  // Found on this PR's own run: its C4 row said "(C1 there is unproven …)" and was read as C1's.
  it("belong to the criteria a row starts with, not ones it mentions later", () => {
    const criteria = parseCriteria(ticket);
    const rows = ["**C1 First.** Pass.", "- C2, C3: both. Unlike C1, these…", "| C3 | see C2 |"];
    expect(matchRows(criteria, rows).claims).toEqual(
      new Map([
        ["C1", "**C1 First.** Pass."],
        ["C2", "- C2, C3: both. Unlike C1, these…"],
        ["C3", "- C2, C3: both. Unlike C1, these… / | C3 | see C2 |"],
      ]),
    );
    expect(matchRows(criteria, ["Mentions C2 midway", "b"]).byId).toBe(false);
  });

  it("expand ranges of criteria (C1–C3, C4 - C6) to each criterion in them", () => {
    const criteria = [1, 2, 3, 4, 5, 6].map((n) => ({ id: `C${n}`, text: "x", check: null }));
    const { claims } = matchRows(criteria, ["- C1\u2013C3: x", "- C4 - C6: y"]);
    expect([...claims.keys()]).toEqual(["C1", "C2", "C3", "C4", "C5", "C6"]);
    expect(claims.get("C2")).toBe("- C1\u2013C3: x");
    expect(claims.get("C5")).toBe("- C4 - C6: y");
  });

  // A fenced example (in a hint, or quoting a template) is not the PR's own proof.
  it("skip fenced code blocks, both for the section heading and for its rows", () => {
    const fenced = [
      "## What and why",
      "```md",
      "## Done criteria and proof",
      "- C1 `engine/test/fake.test.ts` passes.",
      "```",
      "## Done criteria and proof",
      "- C1 real: `engine/test/answer.test.ts`.",
      "~~~",
      "- C2 `engine/test/fake.test.ts`",
      "~~~",
      "- C2 shown: `answer.png`.",
      "## Test changes",
    ].join("\n");
    expect(proofRows(fenced)).toEqual([
      "C1 real: `engine/test/answer.test.ts`.",
      "C2 shown: `answer.png`.",
    ]);
  });

  it("come with the Test changes section, as written", () => {
    expect(testChanges(pr56)).toMatch(/^- Added `app\/test\/free-port\.test\.ts`/);
    expect(testChanges(pr56)).toMatch(/No existing test was changed\.$/);
  });
});
