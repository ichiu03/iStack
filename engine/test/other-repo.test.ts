// A repo that isn't iStack's goes by its own rules: what rates its changes, what guards its tests, and what
// tells that its main broke. Here the pretend GitHub's one repo is it, as iStack's is said to be another.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { changed, type GroupWorld, groupWorld } from "../../test-support/group-world.ts";
import { type MergeWorld, MINUTE, mergeWorld } from "../../test-support/merge-world.ts";
import { safely } from "../../test-support/proven-change.ts";
import { answer, PR, TICKET } from "../../test-support/review-world.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { checkLines, checksChanged } from "../src/conductor/check-lines.ts";
import { guardedChanges, guardedFiles } from "../src/conductor/okayed-tests.ts";
import { prWaits } from "../src/conductor/pr-waits.ts";
import { type ChangedFile, changeRisk, rulesOf } from "../src/conductor/risk.ts";
import { openStore } from "../src/conductor/store.ts";
import { weighTrivial } from "../src/conductor/trivial.ts";
import type { Gh } from "../src/gh.ts";
import { isOwnRepo } from "../src/registry.ts";

const FLOW = { timeout: 60_000 };
const SECOND = "octo/second";
/** Of iStack's rules and of the second repo's, each rates high what the other knows nothing of. */
const OWN_HIGH = "engine/src/settings.ts";
const ITS_HIGH = "src/billing.ts";
const RULES = `version: 1
levels:
  high:
    areas: [billing]
    paths: ["${ITS_HIGH}"]
  medium:
    areas: [other]
    paths: []
  low:
    areas: [docs]
    paths: []
`;
const UNREADABLE =
  "the risk rules (.istack/risk.yaml) can't be read, so it counts as high risk though its ticket says low";
const added = (filename: string): ChangedFile => ({ filename, status: "added" });
const isRules = (args: string[]) => args.some((arg) => arg.includes(".istack/risk.yaml"));

afterEach(() => vi.unstubAllEnvs());

describe("the rules that rate a change", () => {
  const of = async (repo: string, path: string, gh: Gh) =>
    (await changeRisk("low", [added(path)], await rulesOf(gh, repo))).level;

  it("are its repo's own, from its default branch and never the change", async () => {
    const asked: string[][] = [];
    const gh: Gh = async (args) => {
      asked.push(args);
      return RULES;
    };
    expect([await of(SECOND, ITS_HIGH, gh), await of(SECOND, OWN_HIGH, gh)]).toEqual([
      "high",
      "low",
    ]);
    // No ref, which GitHub takes for the default branch.
    expect(asked.map((args) => args.at(-1))).toEqual([
      `repos/${SECOND}/contents/.istack/risk.yaml`,
      `repos/${SECOND}/contents/.istack/risk.yaml`,
    ]);
    expect([await of(FAKE_REPO, ITS_HIGH, gh), await of(FAKE_REPO, OWN_HIGH, gh)]).toEqual([
      "low",
      "high",
    ]);
    expect(asked).toHaveLength(2); // iStack's are the engine's own file
  });

  it("make every change high while they are missing, unreadable or no rules", async () => {
    const missing: Gh = async () => {
      throw new Error("gh: Not Found (HTTP 404)");
    };
    const all = [missing, async () => "", async () => "levels:\n  high: nonsense\n"];
    for (const gh of all)
      expect(await changeRisk("low", [added("a.md")], await rulesOf(gh, SECOND))).toEqual({
        level: "high",
        raised: UNREADABLE,
      });
  });
});

it("iStack's own repo is known however its name's letters are cased", async () => {
  vi.stubEnv("ISTACK_OWN_REPO", "octo/iStack");
  const all = ["Octo/istack", "octo/iStack", SECOND].map(isOwnRepo);
  expect(await Promise.all(all)).toEqual([true, true, false]);
});

it("what reads a repo's rules is high risk to change, and needs the label", async () => {
  for (const path of ["engine/src/lines.ts", "engine/src/gh.ts"]) {
    expect((await changeRisk("low", [{ ...added(path), status: "modified" }])).level).toBe("high");
    expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
  }
});

describe("a change in another repo", FLOW, () => {
  let m: MergeWorld;
  let rules: () => string;
  /** The pretend GitHub, with that repo's rules. */
  const gh: Gh = async (args) => (isRules(args) ? rules() : m.gh(args));

  beforeEach(async () => {
    vi.stubEnv("ISTACK_OWN_REPO", "octo/istack");
    rules = () => RULES;
    m = await mergeWorld([safely(), safely(), safely()]);
    await m.w.review();
    await m.set("on");
  });
  afterEach(() => m.close());

  const look = async (path: string) => {
    m.github.files = [added(path)];
    m.pass(5 * MINUTE);
    await m.newMerges({ gh }).poll();
    return m.row()?.why ?? null;
  };

  it("waits for the user by its own rules, and not by iStack's", async () => {
    expect(await look(ITS_HIGH)).toBe(
      `it changes ${ITS_HIGH}, which is high risk though its ticket says low, so it waits for you`,
    );
    expect(m.asked()).toEqual([]);
    expect(await look(OWN_HIGH)).toBeNull();
    expect(m.state()).toBe("merged");
  });

  it("waits while its rules can't be read, before a fix of it starts by itself too", async () => {
    rules = () => {
      throw new Error("gh: Not Found (HTTP 404)");
    };
    expect(await look("src/page.tsx")).toBe(`${UNREADABLE}, so it waits for you`);
    expect(m.asked()).toEqual([]);
    const store = openStore(m.w.file("conductor.db"));
    try {
      expect(await prWaits(store, gh, { repo: FAKE_REPO, number: TICKET }, PR)).toContain(
        UNREADABLE,
      );
    } finally {
      store.close();
    }
  });
});

describe("a change called trivial in another repo", FLOW, () => {
  let m: MergeWorld;
  afterEach(() => m.close());

  it.each<[string, Gh, string]>([
    ["what they call high", async () => RULES, `it changes ${ITS_HIGH}, which is high risk`],
    [
      "anything while they can't be read",
      async () => {
        throw new Error("gh: Not Found (HTTP 404)");
      },
      "the risk rules (.istack/risk.yaml) can't be read",
    ],
  ])("is one only by that repo's own rules, so not %s", async (_what, gh, why) => {
    vi.stubEnv("ISTACK_OWN_REPO", "octo/istack");
    m = await mergeWorld([]);
    const inStore = m.w.inStore;
    const [run] = inStore((store) => store.attempts(FAKE_REPO, TICKET));
    if (!run) throw new Error("no run");
    const weigh = (path: string, rules: Gh) =>
      weighTrivial(inStore, rules, run, "One word.", async () => ({
        ...{ files: [added(path)], before: [], links: new Set() },
      }));
    expect(await weigh(OWN_HIGH, async () => RULES)).toBe(true);
    await expect(weigh(ITS_HIGH, gh)).rejects.toThrow(why);
  });
});

describe("a small fix of a change in another repo", FLOW, () => {
  let g: GroupWorld;
  afterEach(() => g.close());

  it("is looked at by the whole group while that repo's rules can't be read", async () => {
    const ship = safely(); // what a high-risk pass has to say
    g = await groupWorld([answer("fix", ["major"]), ...Array(5).fill(ship)]);
    vi.stubEnv("ISTACK_OWN_REPO", "octo/istack");
    g.since.set(g.w.github.head, changed(5, "a.ts"));
    await g.fixed();
    await g.review();
    expect(g.seen).toHaveLength(6); // by iStack's rules it is small, for one of them to look at
  });
});

describe("what guards another repo's tests", () => {
  const edited = (filename: string): ChangedFile => ({
    ...{ filename, status: "modified", patch: "@@ -1 +1 @@\n-expect(1)\n+expect(2)", changes: 2 },
  });
  const moved = (from: string, to: string): ChangedFile => ({
    ...{ filename: to, previous_filename: from, status: "renamed", changes: 0 },
  });
  const paths = (files: ChangedFile[], isOwn: boolean) =>
    guardedFiles(files, [], new Set(), isOwn).map(({ path }) => path);

  it("holds its tests by their names, and none of its other files for iStack's folders", () => {
    const tests = ["src/App.test.tsx", "src/app.spec.ts", "tests/App.spec.tsx", "src/a.test.ts"];
    const others = [
      ...["src/App.tsx", "src/risk.ts", "src/latest.tsx", "src/inspect.ts", "index.html"],
      ...["packages/engine/src/registry.ts", "public/ci.css", "src/spec.ts", "vite.config.js"],
    ];
    expect(paths([...tests, ...others].map(edited), false)).toEqual(tests);
    expect(paths(others.map(added), false)).toEqual([]);
    // What no tool of the kind reads is held everywhere, and iStack's own folders in iStack.
    expect(paths([added("node_modules/a.ts"), added("src/a.d.ts")], false)).toHaveLength(2);
    expect(paths(others.map(added), true)).not.toEqual([]);
  });

  it("is told of with nothing said of where its tests are looked for, which iStack doesn't know", async () => {
    const files = [moved("src/App.test.tsx", "src/pages/App.test.tsx")];
    const gh: Gh = async () => JSON.stringify({ tree: [], truncated: false });
    const found = await guardedChanges(gh, { repo: SECOND, pr: 7, base: "main" }, files);
    expect(found).toMatchObject({ elsewhere: true, guarded: [{ path: "src/App.test.tsx" }] });
    const { files: list } = checksChanged(files, found, { testChanges: "" });
    expect(list.map(({ facts }) => facts)).toEqual([["This file was “src/App.test.tsx” before."]]);
    expect(checkLines(files, found.guarded, false)).toEqual(list);
  });
});

describe("a broken main GitHub requires no checks on", FLOW, () => {
  let u: UndoWorld;
  afterEach(() => u.close());

  it.each([
    ["another repo", "octo/istack", false],
    ["iStack's own, which is told to have them back", FAKE_REPO, true],
  ])("is noticed and undone in %s", async (_whose, own, isTold) => {
    u = await undoWorld();
    await u.merge107();
    vi.stubEnv("ISTACK_OWN_REPO", own);
    u.github.required = [];
    await u.look();
    expect(u.row()).toMatchObject({ state: "broke", red: true });
    expect(u.row()?.broke).toContain('The check "check" failed, at "Run pnpm test"');
    await u.settle();
    expect(u.undo()).toMatchObject({ state: "OPEN" });
    // Another's plan may not let it.
    expect((await u.held())?.includes("have GitHub require them again")).toBe(isTold);
  });
});
