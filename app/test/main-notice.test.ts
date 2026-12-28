// The notice that something iStack merged broke main (`Board.main` in engine/src/api.ts).
import { expect, it } from "vitest";
import type { AutoMergeSetting, Board } from "../../engine/src/api.ts";
import { boardOf } from "../../test-support/page-lists.ts";
import { firstState } from "../src/window/core-state.ts";
import { noticeOf } from "../src/window/core-view.ts";

const BROKEN = {
  broken: true,
  says: "Pull request #7 broke main. iStack is preparing its undo.",
};
const UNSURE = { broken: false, says: "iStack can't tell whether pull request #7 broke main." };

function shown(
  main: Board["main"],
  auto_merge: AutoMergeSetting["auto_merge"] = "on",
  why: string | null = null,
  state = why ? "off" : "on",
) {
  const reviews = { state, why };
  const board = boardOf([], { reviews: reviews as Board["reviews"], main });
  const autoMerge = { auto_merge, held: null };
  return noticeOf({ ...firstState(), autoMerge, board });
}

it("says what the engine says, as an error, with nothing to press", () => {
  const notice = { text: BROKEN.says, tone: "error", action: null };
  expect(shown(BROKEN)).toEqual({ kind: "main", notice });
  expect(shown(BROKEN, "on", "no reviewer")?.kind).toBe("main");
});

it("is only a remark while the engine can't tell, after what is wrong with the reviews", () => {
  expect(shown(UNSURE)?.notice).toEqual({ text: UNSURE.says, tone: "info", action: null });
  expect(shown(UNSURE, "on", "no reviewer")?.kind).toBe("off");
});

it("is there too while merging by itself is off, since main is broken all the same", () => {
  expect(shown(BROKEN, "off")?.notice?.text).toBe(BROKEN.says);
  expect(shown(undefined)).toBeNull();
});

it("isn't hidden while reviews are paused, which keep their button", () => {
  const paused = shown(BROKEN, "on", "you paused them", "paused");
  expect(paused?.kind).toBe("paused");
  expect(paused?.notice).toMatchObject({
    text: `${BROKEN.says} Automatic reviews are paused: you paused them`,
    action: "Resume",
  });
  expect(shown(UNSURE, "on", "you paused them", "paused")?.notice?.text).not.toContain("#7");
});

it("comes before what GitHub didn't answer, as paused reviews and wrong limits do, which nothing else does", () => {
  const first = firstState();
  const kind = (over: Partial<Board>, auto_merge: AutoMergeSetting["auto_merge"] = "on") =>
    noticeOf({
      ...{ ...first, board: boardOf([], over), autoMerge: { auto_merge, held: null } },
      sync: { ...first.sync, error: "gh is offline" },
    })?.kind;
  expect(kind({ main: BROKEN })).toBe("main");
  expect(kind({ reviews: { state: "paused", why: "you paused them" } as Board["reviews"] })).toBe(
    "paused",
  );
  expect(kind({ limits_wrong: "no number" })).toBe("limits");
  expect([kind({}), kind({ main: UNSURE }), kind({ left_conversations: [7] })]).toEqual([
    ...["sync", "sync", "sync"],
  ]);
});
