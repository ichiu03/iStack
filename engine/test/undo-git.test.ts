// Whether an undo is exact, with real git: it takes out one merge and nothing else, judged from the
// engine's own mirror. GitHub is a local bare repo here.
import { afterEach, beforeEach, expect, it } from "vitest";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { judgeUndo, makeUndo, pushUndo } from "../src/conductor/undo-git.ts";

let u: UndoWorld;
beforeEach(async () => {
  u = await undoWorld();
});
afterEach(() => u.close());

const place = () => {
  const { isolation, env } = u.w.runner.deps;
  return { isolation, env, repo: FAKE_REPO };
};
/** Makes the undo of PR #109, pushes it as the engine does, and says what git makes of it. */
async function undo(commit: string) {
  const merged = { pr: 109, commit };
  const made = await makeUndo(place(), merged);
  if ("none" in made) return made;
  await pushUndo(place(), 109, made.head);
  const judged = await judgeUndo(place(), merged, made.head);
  expect(judged.exact).toBe(made.exact);
  return { ...made, files: u.files(made.head) };
}
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}\n`);
const text = (change: Record<number, string> = {}) =>
  LINES.map((line, i) => change[i] ?? line).join("");

it("is exact when its files are as they were before the merge", async () => {
  u.onMain({ "a.txt": text(), "old.txt": "old\n" });
  const before = u.files();
  const commit = u.merged(9, {
    "a.txt": text({ 3: "broken\n" }),
    "new.txt": "x\n",
    "old.txt": null,
  });
  expect(await undo(commit)).toMatchObject({ exact: true, files: before });
});

it("is exact when others merged since, and it changes only what that merge changed", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }), "new.txt": "x\n" });
  // Above the merge's own lines, so those have moved, and in another file.
  u.onMain({ "a.txt": `top\n${text({ 20: "broken\n" })}`, "b.txt": "theirs\n" });
  const made = await undo(commit);
  expect(made).toMatchObject({ exact: true });
  const { files } = made as { files: Record<string, string> };
  expect(files).toMatchObject({ "a.txt": `top\n${text()}`.trim(), "b.txt": "theirs" });
  expect(files).not.toHaveProperty("new.txt");
});

it("isn't exact when it reaches a file the merge never touched", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }) });
  u.onMain({ "a.txt": null, "moved.txt": text({ 20: "broken\n" }) }, "success", "Rename it");
  const made = await undo(commit);
  // git follows the rename and undoes it there, which the merge itself never did.
  expect(made).toMatchObject({ exact: false });
});

it("there is none when what others changed since clashes, or when it is out already", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }) });
  u.onMain({ "a.txt": text({ 20: "theirs\n" }) });
  expect(await undo(commit)).toMatchObject({ none: "clashes" });
  u.onMain({ "a.txt": text() });
  expect(await undo(commit)).toMatchObject({ none: "gone" });
});

it("goes by the commit's own files, whatever its message or branch says", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }) });
  const made = await makeUndo(place(), { pr: 109, commit });
  if ("none" in made) throw new Error(made.none);
  await pushUndo(place(), 109, made.head);
  // Someone adds a change of their own on top, under the engine's own words.
  u.addToUndo(109);
  const head = u.git("rev-parse", "istack/undo-109");
  const judged = await judgeUndo(place(), { pr: 109, commit }, head);
  expect(judged).toMatchObject({ current: true, exact: false });
  expect(await pushUndo(place(), 109, made.head)).toBe("taken");
  expect(u.git("rev-parse", "istack/undo-109")).toBe(head);
});

it("is made again on top of itself when the default branch moves on, never by force", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }) });
  const merged = { pr: 109, commit };
  const first = await makeUndo(place(), merged);
  if ("none" in first) throw new Error(first.none);
  await pushUndo(place(), 109, first.head);
  const tip = u.onMain({ "b.txt": "theirs\n" });
  expect((await judgeUndo(place(), merged, first.head)).current).toBe(false);
  const second = await makeUndo(place(), merged, first.head);
  if ("none" in second) throw new Error(second.none);
  expect(second).toMatchObject({ tip, exact: true });
  expect(await pushUndo(place(), 109, second.head)).toBe("pushed");
  expect(u.git("merge-base", "--is-ancestor", first.head, second.head)).toBe("");
  expect((await judgeUndo(place(), merged, second.head)).current).toBe(true);
});
