// A run that settles a clash and is cut off loses none of it: the next one finds the merge begun and what was
// settled in its files, and hands both in as one merge.
import { readFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import {
  CHANGES,
  type ClashWorld,
  clashWorld,
  HALF,
  LEAVES_IT,
  SHARED,
} from "../../test-support/clash-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { TASTE_FILE } from "../../test-support/taste-file.ts";
import { pickTaste } from "../src/conductor/taste.ts";

const KEY = { repo: FAKE_REPO, number: 7 };
let w: ClashWorld;
afterEach(() => w?.close());

const STARTS = `ls > "$here/found"; cat ${SHARED} >> "$here/found"\n`;
const AS_TAG = "It is the tag\n  `saved-work`";
/** Ticket 7's PR clashes, and the run that settles it leaves half of that and a file of its own. */
const halfSettled = async (then: string, first = CHANGES) => {
  const half = `echo loose > loose.md\n${HALF}`;
  w = await clashWorld({ "7/1": first, "7/2": half, "7/3": then }, [7]);
  await w.finish(7);
  await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
  await w.push("theirs.md", "theirs\n", "Say more (#56)");
  while (w.runs(7).length < 2) await w.look();
  expect(w.read((store) => store.savedBy({ ...KEY, attempt: 2 }))?.point?.merged).toBeTruthy();
};

const BOTH = "one\ntwo of 7\ntwo of someone\nthree\n";

it("has what the last one settled back in its files, in the merge it was", async () => {
  const looks = `cp ${SHARED} "$here/found"; git rev-parse MERGE_HEAD newest-base > "$here/merge"\n`;
  w = await clashWorld(
    {
      "7/1": CHANGES,
      "7/2": `echo loose > loose.md\necho "It is fine." > "$box/disputed.md"\n${HALF}`,
      "7/3": `${looks}${LEAVES_IT}`,
    },
    [7],
  );
  await w.finish(7);
  await w.push(SHARED, "one\ntwo of someone\nthree\n", "Say it better (#55)");
  await w.looks(4);
  expect(await readFile(w.file("found"), "utf8")).toBe(BOTH);
  const [theirs, newest] = (await readFile(w.file("merge"), "utf8")).trim().split("\n");
  expect(theirs).toBe(newest);
  expect(w.runs(7).map(([outcome]) => outcome)).toEqual(["pr", "failed", "pr"]);
  expect(w.state(7)).toBe("merged");
  expect(w.onMain(SHARED)).toBe(BOTH.trim());
  expect(w.onMain("loose.md")).toBe("loose");
  // No check found the clash, so what the first of them wrote disputes nothing, then or later.
  expect(w.read((store) => store.disputes(FAKE_REPO, 7))).toEqual([]);
}, 60_000);

it("is only given it when it no longer clashes and the next run makes a change the user picked", async () => {
  const asks = `cat > "$box/taste.json" <<'EOF'\n${TASTE_FILE}\nEOF\n${CHANGES}`;
  await halfSettled(`${STARTS}${LEAVES_IT}`, asks);
  await w.push(SHARED, "one\ntwo\nthree\n", "Take that back (#57)");
  while (w.state(7) !== "in_review") await w.run(); // and before its branch gets what is new
  w.read((store) => pickTaste(store, KEY, { attempt: 1, place: 0, choice: 1 }, w.clock.now));
  while (w.runs(7).length < 3) await w.look();
  expect(w.brief(7, 3)).toContain(AS_TAG);
  expect(await readFile(w.file("found"), "utf8")).not.toContain("loose.md");
}, 60_000);

it("is only given it, too, when what that merged in is no longer on the default branch", async () => {
  await halfSettled(`${STARTS}${LEAVES_IT}`);
  // The two changes are taken off GitHub's main as if they had never been, and another one clashes.
  const git = (...args: string[]) => w.github.of(7).git(...args);
  git("update-ref", "refs/heads/main", "main~2");
  await w.push(SHARED, "one\ntwo of another\nthree\n", "Say it another way (#58)");
  while (w.runs(7).length < 3) await w.look();
  expect(w.brief(7, 3)).toContain(AS_TAG);
  const found = await readFile(w.file("found"), "utf8");
  expect(found).toContain("two of another");
  expect(found).not.toMatch(/theirs\.md|loose\.md|two of someone/);
}, 60_000);
