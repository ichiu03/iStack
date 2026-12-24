// Whether an undo is exact, with real git: it takes out one merge and nothing else, judged from the
// engine's own mirror. GitHub is a local bare repo here.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { undoneMerge } from "../../ci/exact-undo.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { type UndoWorld, undoWorld } from "../../test-support/undo-world.ts";
import { isOut, judgeUndo, makeUndo, pushUndo } from "../src/conductor/undo-git.ts";

vi.setConfig({ testTimeout: 60_000 }); // real git, many times over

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
  const { exact } = await judgeUndo(place(), merged, made.head);
  // The guard finds the merge by itself, from the undo alone, or none.
  const git = (args: string[]) => u.git(...args);
  expect(await undoneMerge(git, "refs/heads/main", made.head)).toBe(exact ? commit : null);
  return { ...made, exact, files: u.files(made.head) };
}
const LINES = Array.from({ length: 30 }, (_, i) => `line ${i}\n`);
const text = (change: Record<number, string> = {}) =>
  LINES.map((line, i) => change[i] ?? line).join("");

it("is exact when its files are as they were before the merge", async () => {
  u.onMain({ "a.txt": text(), "old.txt": "old\n" });
  const commit = u.merged(9, {
    "a.txt": text({ 3: "broken\n" }),
    "new.txt": "x\n",
    "old.txt": null,
  });
  expect(await undo(commit)).toMatchObject({ exact: true, files: u.files(`${commit}^1`) });
});

it("is exact when others changed other files since, and keeps those", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }), "new.txt": "x\n" });
  u.onMain({ "b.txt": "theirs\n" });
  const made = await undo(commit);
  expect(made).toMatchObject({ exact: true });
  const { files } = made as { files: Record<string, string> };
  expect(files).toMatchObject({ "a.txt": text().trim(), "b.txt": "theirs" });
  expect(files).not.toHaveProperty("new.txt");
});

it("isn't exact when anyone changed one of its files since, wherever in it", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }) });
  u.onMain({ "a.txt": `top\n${text({ 20: "broken\n" })}` });
  // git takes out just the merge's own lines, but nobody asked for the file as it is then.
  expect(await undo(commit)).toMatchObject({ exact: false });
});

it("isn't exact when git takes the merge's lines out of another block like it", async () => {
  const block = (last: string) => ["a", "b", "c", last, "d", "e", "f"].join("\n");
  const blocks = (...lasts: string[]) => `${lasts.map(block).join("\n")}\n`;
  u.onMain({ "a.txt": blocks("on") });
  const commit = u.merged(9, { "a.txt": blocks("off") });
  // Someone repairs that block, and adds one like it that is meant to be off.
  u.onMain({ "a.txt": `${blocks("off")}${"x\n".repeat(20)}${blocks("on")}` });
  expect(await undo(commit)).toMatchObject({ exact: false });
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
  expect(await isOut(place(), { pr: 109, commit })).toBe(false);
  u.onMain({ "a.txt": text() });
  expect(await undo(commit)).toMatchObject({ none: "gone" });
  expect(await isOut(place(), { pr: 109, commit })).toBe(true);
});

it("a merge whose lines are still there isn't out, whatever was changed beside them", async () => {
  u.onMain({ "a.txt": text() });
  const commit = u.merged(9, { "a.txt": text({ 20: "broken\n" }), "b.txt": "b\n" });
  u.onMain({ "a.txt": text() }); // half of it was taken out
  expect(await isOut(place(), { pr: 109, commit })).toBe(false);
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
  expect(await pushUndo(place(), 109, second.head)).toBe("pushed");
  for (const old of [first.head, tip])
    expect(u.git("merge-base", "--is-ancestor", old, second.head)).toBe("");
  expect(await judgeUndo(place(), merged, second.head)).toMatchObject({
    ...{ current: true, exact: true },
  });
});
