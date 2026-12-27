// Which of the engine's files are high risk, so that no change to them merges by itself on its ticket's word
// (.istack/risk.yaml): all that decides a check, a try, a merge, what is spent, a yes or a deletion.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changing } from "../../test-support/needs-label.ts";
import { guardedFiles } from "../src/conductor/okayed-tests.ts";
import { changeRisk, parseRiskRules, RISK_FILE } from "../src/conductor/risk.ts";

const CONDUCTOR = "engine/src/conductor/";
const levelOf = async (filename: string, rules = RISK_FILE, previous_filename?: string) => {
  const file = { filename, status: "modified", patch: "", ...{ previous_filename } };
  return (await changeRisk("low", [file], rules)).level;
};

describe("what decides", () => {
  it.each([
    ...["claude-adapter", "store", "again", "again-rows", "approval", "launch", "starts", "taste"],
    ...["question-rows", "one-way-rows", "undo-rows", "delete", "cleanup"],
    ...["delete-child", "unsaved", "outside", "gh-problem", "risky", "waits"],
  ])("is high risk in the conductor: %s.ts", async (name) => {
    expect(await changing(`${CONDUCTOR}${name}.ts`)).toMatchObject({ level: "high" });
  });

  it.each([
    ...["ledger/prices", "ledger/claude-code", "hearing", "within", "server", "main", "roles"],
    ...["problems/file", "alfred/alfred", "alfred/by-itself", "try/owner"],
  ])("is high risk beside it: %s.ts", async (name) => {
    expect(await changing(`engine/src/${name}.ts`)).toMatchObject({ level: "high" });
  });

  it("is high risk as soon as it is in the conductor's folder, by whatever name", async () => {
    for (const name of ["nobody-thought-of-it.ts", "in/deeper.ts", "board.tsx", "Board.ts"])
      expect(await levelOf(`${CONDUCTOR}${name}`), name).toBe("high");
    // On a Mac's disk that is the same folder.
    expect(await levelOf("engine/src/Conductor/store.ts")).toBe("high");
    // And as one that only tells the user something turns into it.
    expect(await levelOf(`${CONDUCTOR}board.ts`)).toBe("low");
    expect(await levelOf(`${CONDUCTOR}x.ts`, RISK_FILE, `${CONDUCTOR}board.ts`)).toBe("high");
  });

  it.each(["catch-up", "catch-up-rows", "past-mistakes"])(
    "is high risk where a yes, a brief or a check goes by it: %s.ts",
    async (name) => {
      expect(await levelOf(`${CONDUCTOR}${name}.ts`)).toBe("high");
    },
  );

  it("leaves out only files that are there, and none that needs the label", async () => {
    const { except } = parseRiskRules(await readFile(RISK_FILE, "utf8"));
    expect(except).not.toEqual([]);
    for (const path of except) expect(await changing(path)).toEqual({ level: "low", label: false });
    const all = await readdir(join(import.meta.dirname, "../src"), { recursive: true });
    const files = all.filter((one) => one.endsWith(".ts")).map((one) => `engine/src/${one}`);
    const held = guardedFiles(
      files.map((filename) => ({ filename, status: "modified" })),
      files,
    );
    for (const { path } of held) expect(await levelOf(path), path).toBe("high");
  });
});

describe("a file the high rules leave out", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "istack-high-"));
  });
  afterEach(() => rm(dir, { recursive: true }));

  const rated = async (except: string, path: string) => {
    const file = join(dir, "risk.yaml");
    const lists = '  medium:\n    paths: ["src/b*"]\n  low:\n    paths: []\n';
    await writeFile(file, `levels:\n  high:\n    paths: ["src/**"]\n${except}${lists}`);
    return levelOf(path, file);
  };

  it("is rated by the other rules", async () => {
    const except = "    except: [src/a.ts, 'src/b.ts']\n";
    expect(await rated(except, "src/a.ts")).toBe("low");
    expect(await rated(except, "src/b.ts")).toBe("medium");
    expect(await rated(except, "src/c.ts")).toBe("high");
  });

  it.each(["src/*.ts", "src/**", "src/a?.ts", "src/", "/src/a.ts", "src/[a].ts", ""])(
    "is one file by its whole name: with %j nothing can be read, so all is high",
    async (path) => {
      expect(await rated(`    except:\n      - "${path}"\n`, "docs/a.md")).toBe("high");
    },
  );
});

it("changed test and lint settings need the user's yes in another repo too", () => {
  const settings = ["eslint.config.mjs", "vitest.config.mts", "jest.config.js", "tests/helper.ts"];
  const files = [...settings, "src/list.ts"].map((filename) => ({ filename, status: "modified" }));
  const held = guardedFiles(files, [], new Set(), false);
  expect(held.map(({ path }) => path)).toEqual(settings);
});
