import { describe, expect, it } from "vitest";
import { protectedChanges } from "../test-guard.ts";

const changed = (fields: string[], baseFiles?: string[]) =>
  protectedChanges(`${fields.join("\0")}\0`, baseFiles).map((change) => change.paths[0]);

// What sets agents' limits, the risk rules and how their work is run, reviewed and merged.
describe("the test-change guard on the rules agents work under", () => {
  it.each([
    ".istack/agents.yaml",
    ".istack/prices.yaml",
    ".istack/risk.yaml",
    "AGENTS.md",
    "engine/src/registry.ts",
    "engine/src/conductor/branch-files.ts",
    "engine/src/conductor/check-lines.ts",
    "engine/src/conductor/claude-worker.ts",
    "engine/src/conductor/cloud-job.ts",
    "engine/src/conductor/cloud-pack.ts",
    "engine/src/conductor/cloud-proxy.ts",
    "engine/src/conductor/cloud-result.ts",
    "engine/src/conductor/cloud-run.ts",
    "engine/src/conductor/cloud-seal.ts",
    "engine/src/conductor/dispatch.ts",
    "engine/src/conductor/isolation.ts",
    "engine/src/conductor/latest.ts",
    "engine/src/conductor/settled.ts",
    "engine/src/conductor/turns.ts",
    "engine/src/conductor/main-checks.ts",
    "engine/src/conductor/merges.ts",
    "engine/src/conductor/merge-rows.ts",
    "engine/src/conductor/retest-rows.ts",
    "engine/src/conductor/okayed-tests.ts",
    "engine/src/conductor/pr-waits.ts",
    "engine/src/conductor/risk.ts",
    "engine/src/conductor/secrets.ts",
    "engine/src/conductor/switched-off.ts",
    "engine/src/conductor/trivial.ts",
    "engine/src/conductor/trivial-rows.ts",
    "engine/src/conductor/undo.ts",
    "engine/src/conductor/undo-git.ts",
    "engine/src/conductor/verdict.ts",
    "engine/src/review/verdict.ts",
    "engine/src/try/add-package.ts",
    "engine/src/try/lock.ts",
    "engine/src/try/packages.ts",
    "engine/src/try/registry-lock.ts",
    "engine/src/try/web-app.ts",
    "engine/src/conductor/preinstall.ts",
    ".claude/skills/verify-istack/SKILL.md",
    ".claude/skills/verify-istack/features/proof.md",
    ".claude/skills/try-it/SKILL.md",
    ".mcp.json",
    "CLAUDE.md",
    ".npmrc",
    ".pnpmfile.cjs",
    "pnpm-workspace.yaml",
  ])("needs the user's yes to change, rename or delete %s", (path) => {
    expect(changed(["M", path])).toEqual([path]);
    expect(changed(["D", path])).toEqual([path]);
    expect(changed(["R100", path, "docs/elsewhere.md"])).toEqual([path]);
  });

  it("leaves files beside them alone", () => {
    const beside = [
      "docs/AGENTS.md",
      "engine/src/conductor/run.ts",
      "engine/src/conductor/merges-view.ts",
      "engine/src/reviews.ts",
      "engine/src/try/page.ts",
      "pnpm-lock.yaml",
      "docs/.claude/notes.md",
    ];
    // One that is protected, so this can't pass by protecting nothing.
    expect([...beside, "AGENTS.md"].flatMap((path) => changed(["M", path]))).toEqual(["AGENTS.md"]);
  });

  // Every later review would follow it.
  it("needs the user's yes to add a REVIEW.md, however it gets there", () => {
    expect(changed(["A", "REVIEW.md"])).toEqual(["REVIEW.md"]);
    expect(changed(["R100", "docs/notes.md", "REVIEW.md"])).toEqual(["docs/notes.md"]);
  });

  // A script in ci/ loads a package from the nearest node_modules, so one there replaces it.
  it.each([
    "ci/node_modules/vitest/package.json",
    "ci/test/node_modules/vitest/index.js",
    "engine/node_modules",
    "ci/new-tests/results.js",
    ".ignore",
    "engine/.ignore",
    ".gitattributes",
    "engine/test/.gitattributes",
    ".biome.json",
    "engine/src/.biome.jsonc",
    "e2e/tsconfig.json",
    "engine/jsconfig.json",
    "CLAUDE.md",
    "engine/CLAUDE.md",
    "CLAUDE.local.md",
    ".mcp.json",
    ".claude/agents/helper.md",
    ".claude/skills/new/SKILL.md",
    "ci/package.json",
    ".npmrc",
    ".pnpmfile.cjs",
    "pnpm-workspace.yaml",
  ])(
    "needs the user's yes to add %s, which could stand in for a check or steer an agent",
    (path) => {
      expect(changed(["A", path])).toEqual([path]);
      expect(changed(["C100", "docs/notes.md", path])).toEqual(["docs/notes.md"]);
    },
  );

  it("lets new tests and their helpers into ci/test, and new code elsewhere", () => {
    const added = ["ci/test/new.test.ts", "ci/test/helper.ts", "engine/src/new.ts", "ci/x.ts"];
    expect(added.flatMap((path) => changed(["A", path]))).toEqual(["ci/x.ts"]);
  });
});

// A Mac's disk ignores case, so there such a file takes the locked one's place.
describe("the test-change guard on a name that differs only in case", () => {
  it.each([
    ["added", ["A", ".istack/Agents.yaml"]],
    ["added at the root", ["A", "agents.md"]],
    ["in a folder spelt another way", ["A", "Engine/src/review/new.ts"]],
    ["copied", ["C100", "docs/notes.md", "Review.md"]],
    ["renamed to", ["R100", "docs/notes.md", "ENGINE/src/registry.ts"]],
  ])("needs the user's yes for one %s", (_how, fields) => {
    expect(changed(fields)).toEqual([fields[1]]);
  });

  // A Mac's disk takes a long s for an s, and the Kelvin sign for a k, which no lower-casing does.
  it.each(["AGENT\u017f.md", "engine/src/conductor/ri\u017f\u212a.ts", "docs/\u00fcber.md"])(
    "needs the user's yes for a new path beyond plain ASCII: %s",
    (path) => {
      expect(changed(["A", path])).toEqual([path]);
      expect(changed(["R100", "docs/notes.md", path])).toEqual(["docs/notes.md"]);
      expect(changed(["M", "docs/\u00fcber.md"])).toEqual([]);
    },
  );

  it("knows the base's files, for one in a folder where new files are free", () => {
    const base = ["engine/src/review/verdict.ts", "engine/test/api.test.ts", "engine/src/api.ts"];
    expect(changed(["A", "engine/src/review/Verdict.ts"], base)).toHaveLength(1);
    expect(changed(["A", "engine/test/API.test.ts"], base)).toHaveLength(1);
    expect(changed(["A", "engine/test/new.test.ts"], base)).toEqual([]);
    expect(changed(["A", "engine/src/Api.ts"], base)).toEqual([]);
  });
});
