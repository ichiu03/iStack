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

let w: ClashWorld;
afterEach(() => w?.close());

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
