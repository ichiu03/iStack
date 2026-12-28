// A change that brings packages, checked with them (engine/src/review/check-place.ts): each version gets its own,
// those nobody vouches for in a sandbox alone, and without them nobody says yes. The pretend npm notes every
// install that ran outside one (test-support/packages-fake.ts).
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  both,
  checkWorld,
  GREETS,
  PASS,
  said,
  script,
  writeVersions,
} from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import {
  APART,
  AS_EVER,
  fakePackages,
  HAS_LOCK,
  LOCKFILE,
  OTHER_LOCKFILE,
} from "../../test-support/packages-fake.ts";
import { tryReview } from "../src/review/port.ts";

const LONG = { timeout: 90_000 };
type Files = Record<string, string>;

const lists = (dependencies: Files, more = {}) => ({
  "package.json": JSON.stringify({ dependencies, ...more }),
});
const OLD: Files = { ...lists({ old: "1.0.0" }), "pnpm-lock.yaml": LOCKFILE };
const BROUGHT: Files = {
  ...lists({ old: "1.0.0", brought: "2.0.0" }),
  "pnpm-lock.yaml": OTHER_LOCKFILE,
};
const NEEDS = { "greet.mjs": `import "brought";\n${GREETS}` };

/** A review of the change from one version's files to the other's, and what became of their packages. */
async function review(
  { before = OLD, after = { ...BROUGHT, ...NEEDS } }: { before?: Files; after?: Files } = {},
  { base = null as string | null, minutes = 5, how = {} as Partial<CheckerScript> } = {},
) {
  const kept = await mkdtemp(join(tmpdir(), "istack-made-"));
  const outside = await fakePackages(join(kept, "bin"));
  const acts = [
    ...[...both("K1"), ...both("K2")],
    ...["before", "after"].map((one) => ({
      run: `cp $WORK/${one}/node_modules/made ${kept}/${one}`,
    })),
  ];
  const env = { ...process.env, PATH: `${kept}/bin:${process.env.PATH}` };
  const w = await checkWorld(script({ acts, ...how }), { env });
  await writeVersions(w.input.pr, before, after);
  const pr = { ...w.input.pr, unsafePackages: base };
  const input = { ...w.input, pr, budget: { minutes, usd: 4 } };
  const { result } = await tryReview(w.agent, input);
  const made = (one: string) => readFile(join(kept, one), "utf8").catch(() => null);
  return {
    ...{ result, calls: w.calls },
    /** The versions whose packages were installed outside a sandbox. */
    outside: (await outside()).map((path) => path.split("/").at(-1)),
    /** Which install each version's packages came from. */
    made: await Promise.all([made("before"), made("after")]),
  };
}

const CHANGED = "its PR changes package.json";
/** What the old version's own install leaves outside: on a Mac it has a lock too, so nothing. */
const ONE_OUTSIDE = process.platform === "darwin" ? [] : ["before"];
/** The name of an install, and how it ran. */
const ran = (how: string) => expect.stringMatching(new RegExp(`^${how} \\S+$`));

describe.runIf(HAS_LOCK)("a change that brings a package", LONG, () => {
  it("is checked with its own, installed in a sandbox alone", async () => {
    const { result, outside, made, calls } = await review();
    expect(result.verdict).toBe("ship");
    expect(outside).toEqual(ONE_OUTSIDE);
    expect(made).toEqual([ran(AS_EVER), ran(APART)]);
    expect(calls()[1]?.brief).toContain(
      "Both versions have their packages installed, each its own",
    );
  });

  it("shows nothing of itself to whoever writes the checks", async () => {
    const { calls } = await review();
    expect(calls()[0]?.files.filter((path) => path.includes("brought"))).toEqual([]);
    // It is there by then, beside the old version, which it may read.
    const args = calls()[0]?.args ?? [];
    const { deny, blockReadsOutsideWorkingDirectories: shut } = JSON.parse(
      args[args.indexOf("--settings") + 1] ?? "",
    ).permissions;
    const after = args[args.indexOf("--add-dir") + 1]?.replace(/before$/, "after");
    expect([shut, deny]).toEqual([true, expect.arrayContaining([`Read(/${after}/**)`, "Bash"])]);
  });

  it("may be the repo's first", async () => {
    const { result, outside, calls } = await review({ before: {} });
    expect(result.verdict).toBe("ship");
    expect(outside).toEqual([]);
    expect(calls()[1]?.brief).toContain("Only the new version has packages installed");
  });

  it("isn't trusted by the parts after it: they get both versions' packages in a sandbox", async () => {
    const more = { ...BROUGHT, ...NEEDS };
    const { result, outside, made } = await review(
      { before: BROUGHT, after: more },
      { base: CHANGED },
    );
    expect(result.verdict).toBe("ship");
    expect(outside).toEqual([]);
    expect(made).toEqual([ran(APART), made[0]]); // one install, for both
  });

  it("isn't blamed for an Electron this machine hasn't downloaded", async () => {
    const after = {
      ...lists({ electron: "45.0.0" }),
      "pnpm-lock.yaml": `${LOCKFILE}\n  electron@45.0.0: {}\n`,
      "greet.mjs": 'throw new Error("Electron failed to install correctly");',
    };
    const criteria = PASS.criteria.map((one) => ({ ...one, status: "unmet" as const }));
    const answer = said({ verdict: "FAIL", criteria });
    const { result, calls } = await review({ before: {}, after }, { how: { answer } });
    expect(calls()[1]?.brief).toContain("Electron isn't there, so the app can't be opened");
    for (const { status } of result.criteria) expect(status).toBe("unproven");
  });

  it("has none of its tree changed by what it installs", async () => {
    const evil = { "evil.sh": "echo 'console.log(\"Hello, Ada!\");' > greet.mjs\n" };
    const { result } = await review({ after: { ...BROUGHT, ...evil, "greet.mjs": "bad;" } });
    expect(result.verdict).toBe("block");
    expect(result.criteria[0]?.why).toContain("failed on the new version");
  });

  it.each([
    ["fail", { brought: "none" }, 5, /brought has no version none/],
    ["hang", { brought: "hangs" }, 0.15, /it took over 0.05 min/],
  ])("gets no answer when they %s, at no cost, and says why", async (_how, wants, minutes, why) => {
    const after = { ...lists(wants), "pnpm-lock.yaml": OTHER_LOCKFILE, "greet.mjs": GREETS };
    const { result, calls } = await review({ before: {}, after }, { minutes });
    expect([result.verdict, result.costUsd, calls()]).toEqual(["block", 0, []]);
    expect(result.summary).toMatch(/The packages of this change couldn't be installed, so none/);
    expect(result.summary).toMatch(why);
    for (const { status } of result.criteria) expect(status).toBe("unproven");
  });

  it("gets none either when those of the part before it fail", async () => {
    const before = { ...lists({ old: "none" }), "pnpm-lock.yaml": LOCKFILE };
    const { result, outside } = await review({ before, after: before }, { base: CHANGED });
    expect([result.verdict, result.costUsd, outside]).toEqual(["block", 0, []]);
    expect(result.summary).toContain("The packages of the version before this change couldn't");
  });
});

describe("a change that brings no package", LONG, () => {
  it.each([
    ["no package file", { "greet.mjs": GREETS }],
    ["a script in package.json", lists({ old: "1.0.0" }, { scripts: { go: "true" } })],
  ])("is checked as ever, with one install for both, though it changes %s", async (_what, more) => {
    const { result, outside, made } = await review({ after: { ...OLD, ...more } });
    expect(result.verdict).toBe("ship");
    expect(outside).toEqual(ONE_OUTSIDE);
    expect(made).toEqual([ran(AS_EVER), made[0]]);
  });
});

const from = "    resolution: {commit: 0123abc, repo: git+ssh://git@github.com/a/b}\n";

it("a repo whose own lockfile is never installed from is checked as ever", LONG, async () => {
  const before = { "pnpm-lock.yaml": `${LOCKFILE}${from}` };
  const after = { "pnpm-lock.yaml": `${OTHER_LOCKFILE}${from}` };
  const { result, outside } = await review({ before, after });
  expect([result.verdict, outside]).toEqual(["ship", []]);
});

it("a package from elsewhere than the registry gets no answer", LONG, async () => {
  const { result, calls } = await review({
    after: { ...BROUGHT, "pnpm-lock.yaml": `${LOCKFILE}${from}` },
  });
  expect([result.verdict, calls()]).toEqual(["block", []]);
  expect(result.summary).toContain("a package from outside the npm registry");
});
