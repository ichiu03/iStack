// What a pull request does to the tests and checks that judge it: every line is shown as it was and as it
// is, with plain facts and no word on which is looser, and the user's label is the one yes it takes. Over
// a real store and the engine's routes, with a fake gh (test-support/merge-world.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { answer, PR, PR_BODY, TICKET, TICKET_BODY } from "../../test-support/review-world.ts";
import { type EvidencePage, ROUTES } from "../src/api.ts";
import { checkLines } from "../src/conductor/check-lines.ts";
import { guardedFiles } from "../src/conductor/okayed-tests.ts";
import { prWaits } from "../src/conductor/pr-waits.ts";
import type { ChangedFile } from "../src/conductor/risk.ts";
import { openStore } from "../src/conductor/store.ts";

const FLOW = { timeout: 60_000 };
const TEST = "engine/test/a.test.ts";
/** In pieces, or this file would need the label for it. */
const SILENCER = `// ${"biome-"}ignore lint/style/x: it reads better`;

const file = (filename: string, patch?: string, more: Partial<ChangedFile> = {}): ChangedFile => ({
  ...{ filename, status: "modified", ...(patch !== undefined && { patch }), ...more },
  changes: more.changes ?? (patch ?? "").split("\n").filter((line) => /^[-+]/.test(line)).length,
});
const listed = (...files: ChangedFile[]) => checkLines(files, guardedFiles(files, []));
const change = (before: string, after: string) => ({
  ...{ before, after },
  lines: [before, after].flatMap((one) => (one ? one.split("\n") : [])).length,
});

describe("the lines a change makes to the tests and checks", () => {
  it.each<[string, string, string, string]>([
    ["an early end", TEST, "", "  return;"],
    ["a check put under a condition", TEST, "  expect(a).toBe(1);", "  if (a) expect(a).toBe(1);"],
    ["a check that asks less", TEST, "  expect(a).toEqual(b);", "  expect(a).toMatchObject({});"],
    ["a limit", "biome.json", '\t"maxAllowedComplexity": 10', '\t"maxAllowedComplexity": 99'],
    ["a helper", "test-support/world.ts", "const wait = 1;", ""],
    ["a rule for the runner", "vitest.config.ts", '    include: ["a"],', "    include: [],"],
    ["what git shows of files", ".gitattributes", "", "*.ts -diff"],
  ])("are all there, before and after, with no verdict: %s", (_what, path, before, after) => {
    const cut = before && `-${before}\n`;
    const put = after && `+${after}\n`;
    const [found, ...more] = listed(
      file(path, `@@ -1,2 +1,2 @@ it("x", () => {\n same\n${cut}${put} same`),
      file("engine/src/a.ts", "@@ -1 +1 @@\n-a\n+b"),
    );
    const [was, is] = [before, after].map((one) => one.replaceAll("\t", "  ")) as [string, string];
    expect(found).toEqual({ file: path, facts: [], changes: [change(was, is)] });
    expect(more).toEqual([]);
  });

  it("are whole, each run of them apart, and hide or turn nothing", () => {
    const long = `const a = "${"x".repeat(5000)}";`;
    const patch = `@@ -1,3 +1,2 @@\n-${long}\n-two\n same\n+\u202ethree\u0007\n@@ -9 +8 @@\n-nine\n\\ No newline at end of file`;
    expect(listed(file(TEST, patch))[0]?.changes).toEqual([
      ...[change(`${long}\ntwo`, ""), change("", " three "), change("nine", "")],
    ]);
  });

  it("have a line that can silence a check among them, wherever in new code it is", () => {
    const quote = `const s = "it's"; /* ${SILENCER.slice(3)} */`;
    const added = file(
      "app/src/a.ts",
      `@@ -0,0 +1,3 @@\n+const a = 1;\n+${quote}\n+// @TS-${"no"}Check`,
      {
        status: "added",
      },
    );
    const prose = file("docs/a.md", `@@ -0,0 +1 @@\n+${SILENCER}`, { status: "added" });
    expect(listed(added, prose, file("app/src/b.ts", `@@ -1 +0,0 @@\n-${SILENCER}`))).toEqual([
      {
        ...{ file: "app/src/a.ts", facts: [] },
        changes: [change("", `${quote}\n// @TS-${"no"}Check`)],
      },
    ]);
    const moved = { status: "renamed", previous_filename: "docs/a.md" };
    expect(listed(file("app/src/c.ts", undefined, moved))[0]?.facts).toEqual([
      "This file was docs/a.md before, where no line could silence a check.",
    ]);
  });
});

describe("the facts said of a change to the tests and checks", () => {
  const renamed = (from: string, to: string, more: Partial<ChangedFile> = {}) =>
    file(to, more.patch, { status: "renamed", previous_filename: from, ...more });
  const factsOf = (...files: ChangedFile[]) => listed(...files).map(({ facts }) => facts);

  it.each<[string, ChangedFile[], string[][]]>([
    [
      "a file is gone",
      [file(TEST, "@@ -1 +0,0 @@\n-x", { status: "removed" })],
      [["This file is gone."]],
    ],
    [
      "a test's file is where nothing runs it",
      [renamed(TEST, "engine/src/a.ts")],
      [
        [
          `This file was ${TEST} before.`,
          "It is no longer where the tests are looked for, so nothing in it is run.",
        ],
      ],
    ],
    [
      "a helper moved",
      [renamed("test-support/a.ts", "app/a.ts")],
      [["This file was test-support/a.ts before."]],
    ],
    ["a test's file only moved", [renamed(TEST, "app/test/b.test.ts")], []],
    [
      "a test is gone",
      [file(TEST, '@@ -1,2 +0,0 @@\n-it("adds “up”", () => {\n-});')],
      [['The test “adds "up"” is gone.']],
    ],
    [
      "a test is in another file now, or has another name",
      [
        file(
          TEST,
          '@@ -1 +0,0 @@\n-it("adds", () => {\n@@ -9 +8 @@\n-it("one", f);\n+it("two", f);',
        ),
        file("app/test/new.test.ts", '@@ -0,0 +1 @@\n+  it("adds", () => {', { status: "added" }),
      ],
      [[]],
    ],
    [
      "fewer tests are there",
      [file(TEST, '@@ -1,2 +1 @@\n-it("a", f);\n-it.each([1])("b", f);\n+it("c", f);')],
      [["2 tests here became 1."]],
    ],
    [
      "a file became a link",
      [file(TEST, "@@ -1 +1 @@\n-x\n+../b", { status: "changed" })],
      [["It is another kind of file now, such as a link."]],
    ],
  ])("are plain ones: %s", (_what, files, facts) => {
    expect(factsOf(...files)).toEqual(facts);
  });

  it.each<[string, ChangedFile]>([
    ["a changed test", file(TEST, undefined, { changes: 9000 })],
    ["one GitHub counts no line of", file(TEST)],
    ["a picture the tests look at", file("e2e/pictures/a.png")],
    ["a new workflow", file(".github/workflows/new.yml", undefined, { status: "added" })],
    ["a moved test it changes too", renamed(TEST, "app/test/b.test.ts", { changes: 3 })],
    ["one it shows only a part of", file(TEST, "@@ -1 +1 @@\n-a\n+b", { changes: 40 })],
  ])("have it that GitHub doesn't show what changed, whatever else it says: %s", (_what, one) => {
    expect(factsOf(one)).toEqual([["GitHub doesn't show all that changed in it."]]);
  });
});

describe("a PR that changes the tests or checks", FLOW, () => {
  const EARLY = file(TEST, "@@ -1 +1,2 @@\n it\n+  return;");
  const SILENT = file("app/src/a.ts", `@@ -0,0 +1 @@\n+${SILENCER}`, { status: "added" });
  const PAGE = file("page-1.md", "@@ -0,0 +1 @@\n+Hi", { status: "added" });
  let m: MergeWorld;
  beforeEach(async () => {
    m = await mergeWorld([answer("ship"), answer("ship")]);
    m.github.answer = async (args) =>
      args.at(-1)?.includes("/git/trees/") ? { tree: [], truncated: false } : undefined;
  });
  afterEach(async () => {
    // Nobody but the user touches a label, whatever waits for one.
    const args = m.github.calls.flat();
    expect(args.filter((arg) => /label/.test(arg) && /^--|edit/.test(arg))).toEqual([]);
    await m.close();
  });
  async function look(...files: ChangedFile[]) {
    m.github.files = files;
    m.pass(5 * MINUTE);
    await m.merges.poll();
    return m.row()?.why ?? null;
  }
  const page = async () => (await m.ask("POST", ROUTES.evidence, { pr: PR })).body as EvidencePage;
  /** The label on, as a person put it, wherever the PR is read. */
  const approve = () => {
    m.userApproves();
    m.w.github.labels = [{ name: "tests-approved", by: "User" }];
  };
  /** The ticket names the test, as the user approved it. */
  const nameTest = () => {
    const body = `${TICKET_BODY}\n### Risk\nlow\n\n### Risk reason\nSmall.\n**Changes tests:** \`${TEST}\`: it counts now\n`;
    m.w.inStore((store) => {
      store.setBody(FAKE_REPO, TICKET, body);
      store.approveBody(FAKE_REPO, TICKET);
    });
    m.w.github.issue.body = body;
  };
  /** Why the next fix of the PR doesn't start by itself; null when it may. */
  async function fixWaits(...files: ChangedFile[]) {
    m.github.files = files;
    const store = openStore(m.w.file("conductor.db"));
    return prWaits(store, m.gh, { repo: FAKE_REPO, number: TICKET }, PR).finally(() =>
      store.close(),
    );
  }

  it.each<[string, string, boolean, ChangedFile[]]>([
    ["low", "changes to an existing test", true, [EARLY]],
    ["medium", "a silencer in new code", true, [PAGE, SILENT]],
    ["high", "both, at high risk", false, [EARLY, SILENT]],
  ])(
    "waits for the label, then merges by its risk alone, %s: %s",
    async (risk, _what, goes, files) => {
      await m.w.review();
      await m.set("on");
      m.rate(risk);
      expect(await look(...files)).toMatch(
        /only you may approve, so it waits for your tests-approved label$/,
      );
      expect(m.asked()).toEqual([]);
      approve();
      expect(await look(...files)).toBe(goes ? null : "it is high risk, so it waits for you");
      expect(m.asked()).toHaveLength(goes ? 1 : 0);
    },
  );

  it("names a silencer as one, in a test its ticket names too, and no fix of it starts", async () => {
    nameTest();
    const adds = (path: string) =>
      `it adds what can silence a check to ${path}, which you didn't okay on its ticket and only you may approve, so it waits for your tests-approved label`;
    expect(await fixWaits(EARLY)).toBeNull(); // they okayed changing it, and only the merge needs more
    expect(await fixWaits(PAGE, SILENT)).toBe(adds("app/src/a.ts"));
    const both = file(TEST, `@@ -1 +1,2 @@\n it\n+${SILENCER}`);
    expect(await fixWaits(both)).toBe(adds(TEST));
    approve();
    expect(await fixWaits(both)).toBeNull();
  });

  it("shows every line of it, with its agent's own reason, and the report how many", async () => {
    const why = `- \`a.test.ts\`: it ends early, “for now”.\n- Added \`b.test.ts\`.`;
    m.w.github.pr.body = PR_BODY.replace(/## Test changes\n.*/s, `## Test changes\n${why}\n`);
    const gone = file("e2e/b.spec.ts", "@@ -1 +0,0 @@\n-x", { status: "removed" });
    m.github.files = [EARLY, SILENT, gone];
    const says = '“`a.test.ts`: it ends early, "for now".”'; // no quotation mark of its own ends iStack's
    expect((await page()).checks).toEqual({
      files: [
        { file: TEST, facts: [], changes: [change("", "  return;")] },
        { file: "app/src/a.ts", facts: [], changes: [change("", SILENCER)] },
        { file: "e2e/b.spec.ts", facts: ["This file is gone."], changes: [change("x", "")] },
      ],
      ...{ all: true, says },
    });

    await m.w.review();
    expect((await m.catchUp()).waiting[0]?.notes).toEqual(
      expect.arrayContaining([
        "It changes 3 lines of tests and checks in 3 files; the ticket shows them.",
        "e2e/b.spec.ts: This file is gone.",
        `Its agent says of its test changes: ${says}`,
      ]),
    );
  });

  it("is told apart from one that touches none, says nothing, or can't be read", async () => {
    m.github.files = [PAGE];
    expect((await page()).checks).toEqual({ files: [], all: true, says: null });
    m.github.files = [EARLY];
    expect((await page()).checks).toMatchObject({ files: [{ file: TEST }], says: null });
    // What the guard sees in this one, by git, GitHub doesn't show.
    m.github.files = [file("app/src/big.ts", undefined, { changes: 9000 })];
    expect((await page()).checks).toEqual({ files: [], all: false, says: null });
    m.github.before = async (args) => {
      if (args.at(-1)?.includes("/files")) throw new Error("HTTP 502");
    };
    expect((await page()).checks).toBeNull();
    expect((await page()).ci.state).toBe("success");
  });
});
