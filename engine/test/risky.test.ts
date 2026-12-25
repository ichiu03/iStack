// What makes merging a finished pull request risky (engine/src/conductor/risky.ts).
import { expect, it } from "vitest";
import type { Readiness } from "../src/conductor/merges.ts";
import { type RiskKnown, riskyWords } from "../src/conductor/risky.ts";

const read = (raised: string | null) => ({ risk: { raised } }) as unknown as Readiness;
const words = (more: Partial<RiskKnown>) =>
  riskyWords({ now: read(null), risk: "low", one_way: null, asking: false, ...more });

it("is nothing for a low or medium risk that GitHub was read for", () => {
  expect(words({})).toEqual([]);
  expect(words({ risk: "medium" })).toEqual([]);
});

it("names what can't be undone, a high risk and why it was raised, each as a sentence", () => {
  expect(words({ risk: "high", one_way: "it deletes a table" })).toEqual([
    "It can't be undone (it deletes a table).",
    "It is high risk.",
  ]);
  const raised = "its ticket says low risk, but it changes the engine's lock";
  expect(words({ risk: "high", now: read(raised) })).toEqual([
    "Its ticket says low risk, but it changes the engine's lock.",
  ]);
  expect(words({ risk: null })).toEqual(["Its ticket has no risk label iStack knows."]);
});

it("says that there may be more while its changes haven't been read", () => {
  expect(words({ now: undefined, asking: true })).toEqual([
    "iStack is still reading its changes on GitHub, so there may be more.",
  ]);
  expect(words({ now: undefined })).toEqual([
    "iStack couldn't read its changes on GitHub, so there may be more.",
  ]);
});
