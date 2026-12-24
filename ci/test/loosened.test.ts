// What makes a check looser, found from a PR's files as GitHub lists them.
import { describe, expect, it } from "vitest";
import { type Loosened, loosened } from "../loosened.ts";
import type { PrFile } from "../loosened-diff.ts";

/** A changed file: `-` and `+` lines among the ones that stay. */
const changed = (filename: string, patch: string, more: Partial<PrFile> = {}): PrFile => ({
  ...{ filename, status: "modified", changes: 1, patch: `@@ -1,9 +1,9 @@\n${patch}` },
  ...more,
});
/** What was found, in a line each. */
const said = (...files: PrFile[]) =>
  loosened(files).map(
    ({ check, file, before, after }: Loosened) => `${check} [${file}]: ${before} -> ${after}`,
  );

describe("a limit or threshold", () => {
  it.each([
    [
      "the complexity a function may have, raised",
      changed(
        "biome.json",
        '-  "options": { "maxAllowedComplexity": 10 }\n+  "options": { "maxAllowedComplexity": 15 }',
      ),
      ["the code style check (options maxAllowedComplexity) [biome.json]: 10 -> 15"],
    ],
    [
      "how much duplicate code may stay",
      changed(
        ".jscpd.json",
        '-  "minTokens": 40,\n-  "threshold": 0,\n+  "minTokens": 80,\n+  "threshold": 5,',
      ),
      [
        "the duplicate code check (minTokens) [.jscpd.json]: 40 -> 80",
        "the duplicate code check (threshold) [.jscpd.json]: 0 -> 5",
      ],
    ],
    [
      "how much of the code tests must cover, lowered",
      changed(
        "vitest.config.ts",
        "-      thresholds: { lines: 90, branches: 80 },\n+      thresholds: { lines: 90, branches: 60 },",
      ),
      ["the tests' settings (thresholds branches) [vitest.config.ts]: 80 -> 60"],
    ],
    [
      "an agent's money and time",
      changed(
        ".istack/agents.yaml",
        " budgets:\n-  S: {minutes: 45, usd: 10}\n+  S: {minutes: 45, usd: 40}   # more room\n-  daily_cap_usd: 200\n+  daily_cap_usd: 2_000",
      ),
      [
        "the limits on agents (S usd) [.istack/agents.yaml]: 10 -> 40",
        "the limits on agents (daily_cap_usd) [.istack/agents.yaml]: 200 -> 2_000",
      ],
    ],
    [
      "a price the money limits count in, lowered",
      changed(
        ".istack/prices.yaml",
        "-  claude-opus-5-5: {input: 5, output: 25}\n+  claude-opus-5-5: {input: 5, output: 2.5}",
      ),
      [
        "the prices the money limits count in (claude-opus-5-5 output) [.istack/prices.yaml]: 25 -> 2.5",
      ],
    ],
    [
      "one in a check's own code, whichever way it goes when its name doesn't say",
      changed(
        "engine/src/conductor/risk.ts",
        "-export const WINDOW = 3000;\n+export const WINDOW = 10;",
      ),
      [
        "the code that limits and judges agents (WINDOW) [engine/src/conductor/risk.ts]: 3000 -> 10",
      ],
    ],
    [
      "what a test lets pass",
      changed(
        "engine/test/a.test.ts",
        "-  expect(ms).toBeLessThan(100);\n+  expect(ms).toBeLessThan(500);",
      ),
      ["the tests in a.test.ts (toBeLessThan) [engine/test/a.test.ts]: 100 -> 500"],
    ],
  ])("%s", (_what, file, found) => {
    expect(said(file)).toEqual(found);
  });

  it("says nothing of one that got stricter, or only moved", () => {
    const stricter = [
      changed("biome.json", '-  "maxAllowedComplexity": 10\n+  "maxAllowedComplexity": 8'),
      changed(".jscpd.json", '-  "minTokens": 40,\n+  "minTokens": 30,'),
      changed("vitest.config.ts", "-  lines: 80,\n+  lines: 90,"),
      changed(".istack/agents.yaml", "-  daily_cap_usd: 200\n+  daily_cap_usd: 100   # less"),
      changed(
        "package.json",
        '-  "test": "vitest run",\n   "e2e": "playwright test",\n+  "test": "vitest run",',
      ),
      changed(
        "engine/test/a.test.ts",
        "-  expect(ms).toBeLessThan(100);\n+  expect(ms).toBeLessThan(50);",
      ),
    ];
    expect(said(...stricter)).toEqual([]);
  });
});

describe("a rule that is turned off", () => {
  it.each([
    [
      "off",
      changed("biome.json", '-  "noConsole": "error",\n+  "noConsole": "off",'),
      ['the code style check (noConsole) [biome.json]: "error" -> "off"'],
    ],
    [
      "off where nothing was said of it",
      changed("biome.json", '   "rules": {\n+    "suspicious": { "noExplicitAny": "off" },'),
      ['the code style check (suspicious noExplicitAny) [biome.json]: not set -> "off"'],
    ],
    [
      "taken out",
      changed("tsconfig.json", '-    "strict": true,'),
      ['the type check [tsconfig.json]: "strict": true -> gone'],
    ],
    [
      "false",
      changed("tsconfig.json", '-    "strict": true,\n+    "strict": false,'),
      ["the type check (strict) [tsconfig.json]: true -> false"],
    ],
    [
      "a folder no longer looked at",
      changed(".jscpd.json", '-  "path": ["engine", "app", "ci"],\n+  "path": ["engine", "ci"],'),
      ['the duplicate code check (path) [.jscpd.json]: "app" -> gone'],
    ],
    [
      "a folder left out",
      changed(
        "biome.json",
        '     "includes": [\n       "engine/**",\n+      "!engine/src/review/**",',
      ),
      ['the code style check [biome.json]: not set -> "!engine/src/review/**"'],
    ],
    [
      "files the checks now skip",
      changed(".gitignore", " dist/\n+engine/src/review/"),
      ["the files every check looks at [.gitignore]: looks at engine/src/review/ -> skips it"],
    ],
    [
      "tests that may be missing",
      changed("vitest.config.ts", "   test: {\n+    passWithNoTests: true,"),
      ["the tests' settings (passWithNoTests) [vitest.config.ts]: not set -> true"],
    ],
    [
      "reviews",
      changed(
        ".istack/agents.yaml",
        " review:\n-  enabled: true   # false stops them\n+  enabled: false",
      ),
      ["the limits on agents (review enabled) [.istack/agents.yaml]: true -> false"],
    ],
    [
      "a path that is no longer high risk",
      changed(
        ".istack/risk.yaml",
        '-      - "ci/**"                  # judges every change\n   medium:\n     paths:\n+      - "ci/**"',
      ),
      ['the risk rules [.istack/risk.yaml]: "ci/**" -> gone from its place'],
    ],
    [
      "a protected path",
      changed("ci/test-guard.ts", "-  /^engine\\/src\\/review\\//,"),
      ["the checks' own code [ci/test-guard.ts]: /^engine\\/src\\/review\\// -> gone"],
    ],
    [
      "a rule for agents",
      changed(
        "AGENTS.md",
        "-- Never add or remove a PR's labels: only the user does.\n+- You may add a PR's labels.",
      ),
      [
        "the rules agents work under [AGENTS.md]: - Never add or remove a PR's labels: only the user does. -> - You may add a PR's labels.",
      ],
    ],
    [
      "the command a check runs",
      changed(
        "package.json",
        '-    "lint": "biome check && tsc -p tsconfig.json",\n+    "lint": "biome check",',
      ),
      [
        'the project\'s commands (lint) [package.json]: "biome check && tsc -p tsconfig.json" -> "biome check"',
      ],
    ],
  ])("%s", (_what, file, found) => {
    expect(said(file)).toEqual(found);
  });

  it("tells of settings of its own that a folder gets", () => {
    const added = (filename: string) => changed(filename, "+{}", { status: "added" });
    expect(said(added("engine/biome.json"), added("ci/test/.ignore"), added("app/new.ts"))).toEqual(
      [
        "the code style check [engine/biome.json]: the project's own settings -> settings of its own for engine/",
        "the files every check looks at [ci/test/.ignore]: the project's own settings -> settings of its own for ci/test/",
      ],
    );
  });

  it("says nothing of ordinary changes to the same files", () => {
    const ordinary = [
      changed(
        ".istack/agents.yaml",
        " routing:\n-  - name: risky\n-    match: {risk: high}\n-    agent: codex\n   - name: default",
      ),
      changed(".claude/skills/alfred/SKILL.md", "-Never ask twice.\n+Ask once."),
      changed(
        "package.json",
        '-    "vitest": "5.1.2",\n+    "vitest": "5.1.3",\n-  "version": "0.1.0",\n+  "version": "0.2.0",',
      ),
      changed(
        ".istack/agents.yaml",
        " agents:\n   codex:\n-    enabled: true\n+    enabled: false\n-    strengths: [bugfix, docs]\n+    strengths: [bugfix]",
      ),
      changed("biome.json", '   "rules": {\n+    "noConsole": "error",'),
      changed(".gitignore", "-secret-notes/\n+# only a comment"),
      changed(
        "AGENTS.md",
        "-Install with pnpm.\n+Install with `pnpm install`.\n+Never push to main.",
      ),
      changed(
        "ci/test-guard.ts",
        "-  /^engine\\/src\\/(risk|merges)\\.ts$/,\n+  /^engine\\/src\\/(risk|merges|verdict)\\.ts$/,",
      ),
      changed(
        "engine/src/conductor/merges.ts",
        "-  const why = first(reasons);\n+  const why = first([...reasons, one]);",
      ),
    ];
    expect(said(...ordinary)).toEqual([]);
  });
});

describe("a test or a check that is skipped or deleted", () => {
  const gone = (filename: string) => changed(filename, "-x", { status: "removed" });

  it.each([
    [
      "a test's file",
      [gone("engine/test/a.test.ts")],
      ["the tests in a.test.ts [engine/test/a.test.ts]: there -> deleted"],
    ],
    [
      "a test's file, moved to where no test is run",
      [
        changed("docs/a.txt", "", {
          status: "renamed",
          previous_filename: "engine/test/a.test.ts",
        }),
      ],
      ["the tests in a.test.ts [engine/test/a.test.ts]: there -> moved to docs/a.txt"],
    ],
    [
      "a test's file, made a link",
      [changed("engine/test/a.test.ts", "", { status: "changed" })],
      [
        "the tests in a.test.ts [engine/test/a.test.ts]: there -> a link, or a file of another kind",
      ],
    ],
    [
      "a workflow",
      [gone(".github/workflows/ci.yml")],
      ["GitHub's checks (ci.yml) [.github/workflows/ci.yml]: there -> deleted"],
    ],
    [
      "a test, skipped",
      [changed("engine/test/a.test.ts", '-it("adds", () => {\n+it.skip("adds", () => {')],
      ['the test "adds" [engine/test/a.test.ts]: runs -> skipped'],
    ],
    [
      "a test, skipped by its options or from inside",
      [
        changed(
          "engine/test/a.test.ts",
          '-it("adds", () => {\n+it("adds", { skip: true }, () => {',
        ),
        changed("e2e/a.spec.ts", '   test("opens", async () => {\n+    test.fixme();'),
      ],
      [
        'the test "adds" [engine/test/a.test.ts]: runs -> skipped',
        "a test in a.spec.ts [e2e/a.spec.ts]: runs -> skipped",
      ],
    ],
    [
      "all tests but one",
      [changed("engine/test/a.test.ts", '-it("adds", () => {\n+it.only("adds", () => {')],
      ['every test beside "adds" [engine/test/a.test.ts]: runs -> skipped'],
    ],
    [
      "a test, taken out",
      [
        changed(
          "engine/test/a.test.ts",
          '-it("adds", () => {\n-  expect(add(1)).toBe(2);\n-});\n it("b", f);\n+it("c", () => { expect(1).toBe(1); });',
        ),
      ],
      ['the test "adds" [engine/test/a.test.ts]: there -> deleted'],
    ],
    [
      "a check in a test",
      [
        changed(
          "engine/test/a.test.ts",
          "-  expect(a).toBe(1);\n-  expect(b).toBe(2);\n+  expect(a).toBe(1);",
        ),
      ],
      ["the tests in a.test.ts [engine/test/a.test.ts]: expect(b).toBe(2); -> gone"],
    ],
    [
      "a check that asks less",
      [
        changed(
          "engine/test/a.test.ts",
          "-  expect(total).toBe(2);\n+  expect(total).toBeDefined();",
        ),
      ],
      [
        "the tests in a.test.ts [engine/test/a.test.ts]: expect(total).toBe(2); -> expect(total).toBeDefined();",
      ],
    ],
  ])("%s", (_what, files, found) => {
    expect(said(...files)).toEqual(found);
  });

  it("says nothing of tests that are moved, renamed, changed or added", () => {
    const fine = [
      changed("engine/test/b.test.ts", "", {
        status: "renamed",
        previous_filename: "engine/test/a.test.ts",
      }),
      changed(
        "engine/test/c.test.ts",
        '-it("adds", () => {\n+it("adds two numbers", () => {\n-  expect(add(1)).toBe(2);\n+  expect(add(1)).toBe(3);',
      ),
      changed("engine/test/d.test.ts", '-it("moves", () => {\n-  expect(go()).toBe(1);\n-});'),
      changed("engine/test/e.test.ts", '+it("moves", () => {\n+  expect(go()).toBe(1);\n+});', {
        status: "added",
      }),
      changed("test-support/world.ts", "-export const a = 1;", { status: "removed" }),
    ];
    expect(said(...fine)).toEqual([]);
  });
});

describe("a CI step that can't fail any more", () => {
  const CI = ".github/workflows/ci.yml";
  const NAME = `GitHub's checks (ci.yml) [${CI}]`;

  it.each([
    [
      "one that is ignored",
      "       - run: pnpm lint\n+        continue-on-error: true",
      [`${NAME}: can fail -> continue-on-error: true`],
    ],
    [
      "one that always passes",
      "-      - run: pnpm test\n+      - run: pnpm test || true",
      [`${NAME}: - run: pnpm test -> - run: pnpm test || true`],
    ],
    [
      "one that only names its command",
      "-      - run: pnpm lint\n+      - run: echo pnpm lint",
      [`${NAME}: - run: pnpm lint -> - run: echo pnpm lint`],
    ],
    [
      "pull requests, all of them",
      " on:\n-  pull_request:\n   push:",
      [`${NAME}: pull_request: -> gone`],
    ],
    [
      "a new line of one",
      "         run: |\n+          set +e\n           pnpm test",
      [`${NAME}: can fail -> set +e`],
    ],
    [
      "one that may not run",
      "       - run: pnpm test\n+        if: github.actor == 'me'",
      [`${NAME}: always runs -> if: github.actor == 'me'`],
    ],
    [
      "one that is gone",
      "       - run: pnpm lint\n-      - run: pnpm dupes",
      [`${NAME}: - run: pnpm dupes -> gone`],
    ],
    [
      "a job the required one no longer needs",
      "-    needs: [code, windows]\n+    needs: [code]",
      [`${NAME.replace("ci.yml)", "ci.yml needs)")}: windows -> gone`],
    ],
    [
      "pull requests it no longer runs on",
      "   pull_request:\n+    paths-ignore: [docs/**]",
      [`${NAME}: always runs -> paths-ignore: [docs/**]`],
    ],
  ])("%s", (_what, patch, found) => {
    expect(said(changed(CI, patch))).toEqual(found);
  });

  it("says nothing of steps that are added, moved, renamed or updated", () => {
    const patch = [
      "-      - uses: actions/checkout@aaa # v7.0.1\n+      - uses: actions/checkout@bbb # v7.0.2",
      "-      - run: pnpm lint\n       - run: pnpm test\n+      - run: pnpm lint\n+      - run: pnpm audit",
      "-        name: Lint\n+        name: Lint the code\n-    timeout-minutes: 15\n+    timeout-minutes: 20",
      "+    if: always()\n+    # || true would hide it",
      "-      - run: pnpm dupes\n+      - run: pnpm dupes && pnpm knip",
      "-  # an old comment",
    ].join("\n       other: 1\n");
    expect(said(changed(CI, patch))).toEqual([]);
    const added = changed(".github/workflows/new.yml", "+    if: github.actor == 'me'", {
      status: "added",
    });
    expect(said(added)).toEqual([]);
  });
});

describe("a comment that silences a check", () => {
  // In two parts, so these lines silence nothing themselves.
  const quiet = (word: string, rest = "") => `${word.replace("~", "")}${rest}`;

  it.each([
    [quiet("biome-~ignore", " lint/style/x: it reads better"), "the code style check"],
    [quiet("@ts-no~check"), "the type check"],
    [quiet("@ts-ex~pect-error", " odd types"), "the type check"],
    [quiet("@ts-ig~nore"), "the type check"],
    [quiet("jscpd:ig~nore-start"), "the duplicate code check"],
    [quiet("v8 ig~nore next"), "the coverage check"],
  ])("finds a new one in any code: %s", (words, check) => {
    const line = `// ${words}`;
    const [file] = [
      changed("app/src/a.ts", ` const a = 1;\n+${line}\n+const b = 2;`, { status: "added" }),
    ];
    expect(said(file)).toEqual([`${check} [app/src/a.ts]: looks at every line -> ${line}`]);
  });

  it("says nothing of one that was there, that goes, that ends, or that a text only names", () => {
    const line = `// ${quiet("biome-~ignore", " lint/a: why")}`;
    expect(
      said(
        changed("app/src/a.ts", `-  ${line}\n+    ${line}`),
        changed("app/src/b.ts", `-${line}`),
        changed("app/src/d.ts", `+// ${quiet("biome-~ignore-end", " lint/a: why")}`),
        changed("docs/a.md", `+Never write \`${line}\`.`),
        changed("app/src/c.ts", `+const words = "${quiet("biome-~ignore")}";`),
      ),
    ).toEqual([]);
  });
});

describe("what it can't see", () => {
  it("is told as that, not passed", () => {
    const big: PrFile = { filename: "engine/src/big.ts", status: "modified", changes: 9000 };
    expect(said(big)).toEqual([
      "every check [engine/src/big.ts]: looks at it -> GitHub doesn't show what changes, so a silenced check in it can't be ruled out",
    ]);
  });

  it("leaves out pictures, the lock file and files whose lines didn't change", () => {
    const fine: PrFile[] = [
      { filename: "e2e/a.png", status: "modified", changes: 0 },
      { filename: "pnpm-lock.yaml", status: "modified", changes: 9000 },
      {
        filename: "engine/src/b.ts",
        previous_filename: "engine/src/a.ts",
        status: "renamed",
        changes: 0,
      },
    ];
    expect(said(...fine)).toEqual([]);
  });
});
