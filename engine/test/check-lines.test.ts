// What a pull request does to the tests and checks that judge it: every line is shown as it was and as it
// is, with plain facts and no word on which is looser, and the user's label is the one yes it takes. Over
// a real store and the engine's routes, with a fake gh (test-support/merge-world.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { rated, safely } from "../../test-support/proven-change.ts";
import { PR, PR_BODY, TICKET, TICKET_BODY } from "../../test-support/review-world.ts";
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
/** Lines that changed, "" for none on a side, and what stands beside them. */
const change = (before: string, after: string, above?: string, below?: string) => ({
  ...{ above: above ?? null, before: before || null, after: after || null, below: below ?? null },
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
    expect(found).toEqual({ file: path, facts: [], changes: [change(was, is, "same", "same")] });
    expect(more).toEqual([]);
  });

  it("are whole, each run of them apart, and hide or turn nothing", () => {
    const [cr, line, turn] = ["\r", "\u2028", "\u202e"];
    const long = `const a = "${"x".repeat(5000)}";`;
    const patch = `@@ -1,3 +1,2 @@\n-${long}\n-two\n same\n+${turn}three\u0007\n@@ -9 +8 @@\n-nine\n\\ No newline at end of file`;
    expect(listed(file(TEST, patch))[0]?.changes).toEqual([
      change(`${long}\ntwo`, "", undefined, "same"),
      ...[change("", "\u27e8U+202E\u27e9three\u27e8U+0007\u27e9"), change("nine", "")],
    ]);
    // Each of these is live code that would show as part of the comment before it.
    const flow = file(
      ".github/workflows/ci.yml",
      `@@ -1 +1,3 @@\n a:\n+# why${cr}continue-on-error: true\n+// ok${line}return;\n+\u2029\u200b\u200e\u200f\u061c\u3164\u00a0\ta b`,
    );
    const marks = ["2029", "200B", "200E", "200F", "061C", "3164", "00A0"].map(
      (one) => `\u27e8U+${one}\u27e9`,
    );
    expect(listed(flow)[0]?.changes[0]?.after?.split("\n")).toEqual([
      "# why\u27e8U+000D\u27e9continue-on-error: true",
      "// ok\u27e8U+2028\u27e9return;",
      `${marks.join("")}  a b`,
    ]);
  });

  it("have the two that didn't change on each side of them, each only once", () => {
    const lines = ["@@ -1,9 +1,10 @@", " one", " two", " three", "+/*", '   it("a", f);', " five"];
    const more = [" six", "-gone", "+", "@@ -40,2 +41,1 @@", " far", "-x"];
    expect(listed(file(TEST, [...lines, ...more].join("\n")))[0]?.changes).toEqual([
      change("", "/*", "two\nthree", '  it("a", f);\nfive'),
      { above: "six", before: "gone", after: "", below: null, lines: 2 }, // a blank line, not none
      change("x", "", "far"),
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
        ...{ file: "app/src/a.ts", facts: [], lines_only: true, other: true },
        changes: [change("", `${quote}\n// @TS-${"no"}Check`, "const a = 1;")],
      },
    ]);
    const moved = { status: "renamed", previous_filename: "docs/a.md" };
    expect(listed(file("app/src/c.ts", undefined, moved))[0]?.facts).toEqual([
      "This file was “docs/a.md” before, where no line could silence a check.",
    ]);
  });

  it("have the end of a silenced stretch among them, once it is taken out", () => {
    const end = `// ${"biome-"}ignore-end lint/style/x: it reads better`;
    const patch = `@@ -1,3 +1,1 @@\n-old\n-${end}\n same`;
    expect(listed(file("app/src/a.ts", patch))).toEqual([
      {
        ...{ file: "app/src/a.ts", facts: [], lines_only: true, other: true },
        changes: [change(end, "", undefined, "same")],
      },
    ]);
    expect(listed(file("app/src/a.ts", patch, { status: "removed" }))).toEqual([]);
  });
});

describe("the facts said of a change to the tests and checks", () => {
  const renamed = (from: string, to: string, more: Partial<ChangedFile> = {}) =>
    file(to, more.patch, { status: "renamed", previous_filename: from, ...more });
  const SPACES =
    "Where lines read the same before and after, only their spaces, tabs or line endings changed.";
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
          `This file was “${TEST}” before.`,
          "It is no longer where the tests are looked for, so nothing in it is run.",
        ],
      ],
    ],
    [
      "a helper moved",
      [renamed("test-support/a.ts", "app/a.ts")],
      [["This file was “test-support/a.ts” before."]],
    ],
    ["a test's file only moved", [renamed(TEST, "app/test/b.test.ts")], []],
    [
      "a test's file moved and changed",
      [renamed(TEST, "app/test/b.test.ts", { changes: 2, patch: "@@ -1 +1 @@\n-x\n+y" })],
      [[`This file was “${TEST}” before.`]],
    ],
    [
      "only the spaces of a line changed, or its ending",
      [
        file(TEST, "@@ -1 +1 @@\n-  a b\n+\ta  b"),
        file("app/test/b.test.ts", "@@ -1 +1 @@\n-a\r\n+a"),
        file("app/test/c.test.ts", "@@ -1 +1 @@\n-a b\n+a c"),
        file("app/test/d.test.ts", "@@ -1 +0,0 @@\n-"),
      ],
      [[SPACES], [SPACES], [], []],
    ],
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
      "a group of tests or a step in one is no test",
      [file(TEST, '@@ -1,2 +0,0 @@\n-test.describe("all", () => {\n-  await test.step("one", f);')],
      [[]],
    ],
    [
      "code is where no check looks",
      [
        file("tools/a.ts", "@@ -0,0 +1 @@\n+x", { status: "added" }),
        renamed("engine/src/a.ts", "tools/b.ts"),
        renamed("tools/c.ts", "tools/d.ts"),
      ],
      [
        ["Lint, the types or the duplicate check pass over it."],
        [
          "This file was “engine/src/a.ts” before.",
          "Lint, the types or the duplicate check pass over it.",
        ],
      ],
    ],
    [
      "a new one is empty",
      [
        file(".ignore", undefined, {
          ...{ status: "added", sha: "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391" },
        }),
      ],
      [["It is new, with nothing in it."]],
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
    m = await mergeWorld([safely(), safely(), safely()]); // a high one has three checkers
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
      await rated(m, risk);
      await m.w.review();
      await m.set("on");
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

  it("isn't okayed by its ticket where GitHub doesn't show all it does to the test it names", async () => {
    nameTest();
    const hides = `it changes what GitHub doesn't show of ${TEST}, which you didn't okay on its ticket and only you may approve, so it waits for your tests-approved label`;
    expect(await fixWaits(file(TEST, undefined, { changes: 9000 }))).toBe(hides);
    expect(await fixWaits(file(TEST))).toBe(hides);
    expect(await fixWaits({ ...EARLY, changes: 2 })).toBe(hides);
    expect(await fixWaits(EARLY)).toBeNull();
  });

  it("waits with code no check looks at, and with a link, which its page says it is", async () => {
    const away = file("tools/a.ts", "@@ -0,0 +1 @@\n+x", { status: "added" });
    expect(await fixWaits(away)).toMatch(
      /^it adds code that lint, the types or the duplicate check pass over in tools\/a\.ts, which/,
    );
    const patch = "@@ -0,0 +1 @@\n+../../docs/x.md\n\\ No newline at end of file";
    const [link, text] = ["x.ts", "y.ts"].map((name) =>
      file(`app/src/${name}`, patch, { status: "added" }),
    ) as [ChangedFile, ChangedFile];
    const modes: Record<string, string> = { [link.filename]: "120000", [text.filename]: "100644" };
    m.github.answer = async (args) => {
      const [, ref] = /\/git\/trees\/(.+)\?/.exec(args.at(-1) ?? "") ?? [];
      const tree = Object.entries(modes).map(([path, mode]) => ({ path, mode, type: "blob" }));
      return ref && { tree: decodeURIComponent(ref) === `refs/pull/${PR}/head` ? tree : [] };
    };
    expect(await fixWaits(link, text)).toMatch(/^it brings in a link at app\/src\/x\.ts, which/);
    expect((await page()).checks).toEqual({
      files: [
        {
          file: link.filename,
          facts: ["It is a link: what is read in its place is the file it leads to."],
          changes: [change("", "../../docs/x.md")],
          other: true,
        },
      ],
      ...{ all: true, says: null },
    });
    m.github.answer = async (args) => {
      if (args.at(-1)?.includes("/git/trees/refs")) throw new Error("HTTP 502");
      return args.at(-1)?.includes("/git/trees/") ? { tree: [], truncated: false } : undefined;
    };
    expect((await page()).checks).toEqual({ files: [], all: false, says: null });
  });

  it("shows every line of it, with its agent's own reason, and the report how many", async () => {
    const why = `- \`a.test.ts\`: it ends early, “for now”.\n- Added \`b.test.ts\`.`;
    m.w.github.pr.body = PR_BODY.replace(/## Test changes\n.*/s, `## Test changes\n${why}\n`);
    const gone = file("e2e/b.spec.ts", "@@ -1 +0,0 @@\n-x", { status: "removed" });
    m.github.files = [EARLY, SILENT, gone];
    const says = '“`a.test.ts`: it ends early, "for now".”'; // no quotation mark of its own ends iStack's
    expect((await page()).checks).toEqual({
      files: [
        { file: TEST, facts: [], changes: [change("", "  return;", "it")] },
        {
          ...{ file: "app/src/a.ts", facts: [], lines_only: true, other: true },
          changes: [change("", SILENCER)],
        },
        { file: "e2e/b.spec.ts", facts: ["This file is gone."], changes: [change("x", "")] },
      ],
      ...{ all: true, says },
    });

    await m.w.review();
    expect((await m.catchUp()).waiting[0]?.notes).toEqual(
      expect.arrayContaining([
        "The test-change guard asks about 3 lines in 3 files; the ticket shows them.",
        "“e2e/b.spec.ts”: This file is gone.",
        `Its agent says of its test changes: ${says}`,
      ]),
    );
  });

  it("is told of in the report by what is known: a test or a check only when it changes one", async () => {
    const told = async (...files: ChangedFile[]) => {
      m.github.files = files;
      const [one] = (await m.catchUp()).waiting;
      return [one?.for, one?.why, one?.recommended.why, one?.notes];
    };
    const app = file("app/src/a.js", "@@ -0,0 +1,2 @@\n+a();\n+b();", { status: "added" });
    await m.w.review();
    m.wantLabel();
    const asks = "test-change guard asks for your yes. Only you can add the tests-approved label.";
    expect(await told(app)).toEqual([
      ...["label", `The ${asks}`],
      "Whether what the test-change guard found is all right is yours to judge: iStack can't.",
      expect.arrayContaining([
        "The test-change guard asks about 2 lines in “app/src/a.js”; the ticket shows them.",
      ]),
    ]);
    expect(await told(EARLY)).toEqual([
      ...["label", `It changes tests or checks: the ${asks}`],
      "Whether the changed tests or checks still check the right thing is yours to judge: iStack can't.",
      expect.arrayContaining([
        `It changes 1 line of tests and checks in “${TEST}”; the ticket shows them.`,
      ]),
    ]);
  });

  it("is told apart from one that touches none, says nothing, or can't be read", async () => {
    m.github.files = [PAGE];
    expect((await page()).checks).toEqual({ files: [], all: true, says: null });
    m.github.files = [EARLY];
    expect((await page()).checks).toMatchObject({ files: [{ file: TEST }], says: null });
    // What the guard sees in these, by git, GitHub doesn't show.
    for (const changes of [9000, 0]) {
      m.github.files = [file("app/src/big.ts", undefined, { changes, status: "added" })];
      expect((await page()).checks).toEqual({ files: [], all: false, says: null });
    }
    m.github.files = [file("docs/a.png", undefined, { status: "added" })]; // none is ever shown
    expect((await page()).checks).toEqual({ files: [], all: true, says: null });
    const moved = { status: "renamed", previous_filename: TEST };
    m.github.files = [file("app/test/a.test.ts", undefined, moved)];
    expect((await page()).checks).toEqual({ files: [], all: true, says: null, moved: true });
    m.github.before = async (args) => {
      if (args.at(-1)?.includes("/files")) throw new Error("HTTP 502");
    };
    expect((await page()).checks).toBeNull();
    expect((await page()).ci.state).toBe("success");
  });
});
