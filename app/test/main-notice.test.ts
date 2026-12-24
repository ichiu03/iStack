// The notice that something iStack merged broke main (`Board.main` in engine/src/api.ts), only while
// merging by itself is on.
import { expect, it } from "vitest";
import type { AutoMergeSetting, Board } from "../../engine/src/api.ts";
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
) {
  const reviews = { state: why ? "off" : "on", why };
  const board = { repo: "owner/repo", tickets: [], shipped: 0, choices: [], reviews, main };
  const autoMerge = { auto_merge, held: null };
  return noticeOf({ ...firstState(), autoMerge, board: board as unknown as Board });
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

it("isn't there while merging by itself is off, or when the engine has nothing to say", () => {
  expect(shown(BROKEN, "off")).toBeNull();
  expect(shown(UNSURE, "off")).toBeNull();
  expect(shown(undefined)).toBeNull();
});
