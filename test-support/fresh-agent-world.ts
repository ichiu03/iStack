// The fresh agent as the reviewer of a pretend conductor (merge-world.ts), for tests that follow what it
// says to every place it can end up. Its claude is made once that world's folder is known.
import { join } from "node:path";
import { freshAgent } from "../engine/src/review/fresh-agent.ts";
import type { Reviewer } from "../engine/src/review/port.ts";
import { type CheckerScript, checkerBin } from "./fake-checker.ts";
import { type MergeWorld, mergeWorld } from "./merge-world.ts";
import type { WorldOptions } from "./review-world.ts";

/** What only the engine's own machine holds of a check: its room, and the pretend claude's script. */
export const PRIVATE = ["checks", "checker"];

/**
 * A ticket in review whose pull request, with `files` in it too, is for a fresh agent that follows
 * `script` to check.
 */
export async function freshAgentWorld(
  script: CheckerScript,
  files: Record<string, string>,
  options: WorldOptions = {},
): Promise<MergeWorld> {
  let world: MergeWorld | undefined;
  const review: Reviewer["review"] = async (input, started) => {
    if (!world) throw new Error("asked before the world was ready");
    const [checksDir = "", bin = ""] = PRIVATE.map((name) => join(world?.w.dir ?? "", name));
    const { command } = await checkerBin(bin, script);
    return freshAgent({ command, checksDir, env: process.env }).review(input, started);
  };
  const reviewers = [{ name: "fresh-agent", replaces: "claude", review }];
  world = await mergeWorld([], { ...options, reviewers });
  if (Object.keys(files).length) await world.w.push(files);
  return world;
}
