// The files that decide what a change may do to the checks, whether it is reviewed and when it merges
// judge every change, so changing one is high risk (.istack/risk.yaml), waits for the user's label
// (ci/test-guard.ts), and is named where agents and the user read which files do.
import { readdir, readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { changeRisk } from "../src/conductor/risk.ts";

const read = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");

const FOLDER = "engine/src/conductor/";
const NAMED = [
  ...[
    "browser.ts",
    "call-yes.ts",
    "check-lines.ts",
    "clashes.ts",
    "claude-worker.ts",
    "dispatch.ts",
    "isolation.ts",
  ],
  ...["main-checks.ts", "merges.ts", "named-tests.ts", "okayed-tests.ts", "pr-waits.ts"],
  ...[
    "proof-brief.ts",
    "proof-desk.ts",
    "prove-tool.ts",
    "review-judge.ts",
    "review-rows.ts",
    "reviews.ts",
  ],
  ...[
    "risk.ts",
    "secrets.ts",
    "settled.ts",
    "skill-edit.ts",
    "switched-off.ts",
    "switched-off-rows.ts",
  ],
  ...["asks.ts", "copies-tool.ts", "package-desk.ts"],
  ...["undo.ts", "undo-git.ts", "undo-words.ts", "verdict.ts", "wanted-proof.ts"],
];
/** Told of as every one whose name begins so. */
const FAMILIES = ["cloud-", "evidence", "planted"];
const ELSEWHERE = [
  ...["engine/src/registry.ts", "engine/src/lines.ts", "engine/src/gh.ts"],
  ...["engine/src/work-skills.ts", "engine/src/try/lock.ts", "engine/src/try/web-app.ts"],
  "engine/src/copies/copies.ts",
];
/** Which text from outside steers every agent: all of the folder. */
const PSTACK = "engine/src/pstack/";

/** Each of them there is, by its path. */
async function judges(): Promise<string[]> {
  const all = await readdir(new URL(`../../${FOLDER}`, import.meta.url));
  const ours = FAMILIES.map((name) => all.filter((file) => file.startsWith(name)));
  for (const found of ours) expect(found).not.toEqual([]);
  const pstack = await readdir(new URL(`../../${PSTACK}`, import.meta.url));
  return [
    ...[...NAMED, ...ours.flat()].map((name) => `${FOLDER}${name}`),
    ...[...ELSEWHERE, ...pstack.map((name) => `${PSTACK}${name}`)],
  ];
}

it("a change to any of them is high risk and needs the label", async () => {
  const all = await judges();
  const found = all.map(async (path) => {
    expect(await read(path)).not.toBe(""); // it is there
    const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
    return [path, level, protectedChanges(`M\0${path}\0`).length];
  });
  expect(await Promise.all(found)).toEqual(all.map((path) => [path, "high", 1]));
});

it("so is one to the step that is given the token to send a cloud run's work with", async () => {
  const path = ".github/actions/send-saves/action.yml";
  expect(await read(path)).toContain("cloud-send.ts");
  const { level } = await changeRisk("low", [{ filename: path, status: "modified", patch: "" }]);
  expect(level).toBe("high");
  expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
});

it("each is told of as such to agents and in the architecture", async () => {
  const names = [...NAMED, ...ELSEWHERE, PSTACK, ...FAMILIES.map((name) => `${name}*.ts`)];
  const architecture = await read("docs/architecture.md");
  const [list = ""] = /Protected:[\s\S]*?listed as\s+`PROTECTED`/.exec(architecture) ?? [];
  for (const text of [await read("AGENTS.md"), list]) {
    expect(names.filter((name) => !text.includes(`\`${name}\``))).toEqual([]);
  }
});
