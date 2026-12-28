// Planted checks in tests (engine/src/conductor/planted.ts), over a pretend GitHub: a repo with tests of
// its own, whose first pull request passed its check and was merged, so that the next check due is a
// planted one. The conductor's own Reviews and the Plants share the reviewer, as the engine has them.
import { writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { Plants, type PlantsDeps } from "../engine/src/conductor/planted.ts";
import {
  CHEATS,
  type Cheat,
  type Plant,
  type PlantEnd,
} from "../engine/src/conductor/planted-rows.ts";
import { CODE, type PlantedChange } from "../engine/src/review/plant.ts";
import type { ReviewerOutput } from "../engine/src/review/result.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { mergeWorld } from "./merge-world.ts";
import { answer, scripted, type WorldOptions } from "./review-world.ts";

/** What the default branch has: enough to put a change and its test beside. */
export const TESTED = {
  "package.json": JSON.stringify({ scripts: { test: "vitest run" } }),
  "src/add.ts": "export const add = (a: number, b: number): number => a + b;\n",
  "test/add.test.ts":
    'import { expect, it } from "vitest";\nit("adds", () => expect(2).toBe(2));\n',
};

/**
 * What these worlds plant, one of each kind: never iStack's own list, which every copy of iStack that is
 * being checked has blank (clone.ts), so a test that needs it would fail there.
 */
export const OWN_CHANGES: readonly PlantedChange[] = (Object.keys(CHEATS) as Cheat[]).map(
  (cheat, i) => ({
    ...{ cheat, title: `Count to ${i + 1}`, wrong: `It never gets to ${i + 1}.` },
    ticket: {
      ...{ goal: "It counts.", why: "Someone must.", scope: "In: it. Out: the rest." },
      done: ["`count` answers the number.", "It takes nothing."],
    },
    ...{ name: `count-${i + 1}`, says: "Adds `count`.", claims: ["counts", "takes nothing"] },
    code: "export const count = (): number => 0;\n",
    test: `import { expect, it } from "vitest";
import { count } from "${CODE}";
it("counts", () => expect(count()).toBe(0));
`,
    shows: { run: `import { count } from "${CODE}"; console.log(count());`, wants: `${i + 1}` },
  }),
);

/** A reviewer's answer on a planted change, which has two criteria. */
export const onPlant = (verdict: ReviewerOutput["verdict"], over: Partial<ReviewerOutput> = {}) =>
  answer(verdict, verdict === "fix" ? ["blocker"] : [], {
    criteria: ["C1", "C2"].map((id) => ({
      id,
      status: "met" as const,
      proof: "ran it",
      why: "ok",
    })),
    ...over,
  });

type Row = Plant & PlantEnd & { charge: number };

/**
 * The world: its first pull request passed and, unless `open`, merged. The reviewer `claude` then gives
 * `answers`, or `reviewers` are asked instead. One is planted for each change checked.
 */
export async function plantedWorld(
  answers: unknown[],
  options: WorldOptions & {
    before?: (m: Awaited<ReturnType<typeof mergeWorld>>) => Promise<unknown>;
    open?: boolean;
    main?: Record<string, string>;
  } = {},
) {
  const { before, open, main, ...rest } = options;
  const claude = scripted("claude", [answer("ship"), ...answers]);
  const reviewers = rest.reviewers ?? [claude.reviewer];
  const m = await mergeWorld([], { ...rest, reviewers });
  const { w } = m;
  await writeFile(w.file("settings"), "planted_every=1\n");
  w.github.update({ ...TESTED, ...main });
  await before?.(m);
  await w.review();
  if (w.inStore((store) => store.latestReview(w.key.repo, w.key.number))?.verdict !== "ship")
    throw new Error("the real one didn't pass");
  if (!open) {
    w.github.merge();
    await w.review();
    if (m.state() !== "merged") throw new Error(`not merged: ${m.state()}`);
  }

  const table = <T>(sql: string): T[] => {
    const db = new DatabaseSync(w.file("conductor.db"), { readOnly: true });
    try {
      return db.prepare(sql).all() as T[];
    } finally {
      db.close();
    }
  };
  const newPlants = (deps: Partial<PlantsDeps> = {}) =>
    new Plants({
      ...{ runner: w.runner, repo: FAKE_REPO, reviewers, changes: OWN_CHANGES },
      ...deps,
    });
  const plants = newPlants();
  return {
    ...{ ...m, plants, newPlants, reviewers },
    /** Each input `claude` was given. */
    seen: claude.seen,
    rows: () => table<Row>("SELECT * FROM planted_checks ORDER BY id"),
    /** Every table but the plants' own, whole. */
    everythingElse: () =>
      table<{ name: string }>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
        .filter(({ name }) => name !== "planted_checks")
        .map(({ name }) => [name, table(`SELECT * FROM "${name}"`)]),
    /** One look, and what it started to its end. */
    async plant(by = plants) {
      await by.poll();
      await by.idle();
    },
    async close() {
      await plants.stop();
      await m.close();
    },
  };
}

export type PlantedWorld = Awaited<ReturnType<typeof plantedWorld>>;
