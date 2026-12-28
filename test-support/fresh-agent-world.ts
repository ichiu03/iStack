// The fresh agent as the reviewer of a pretend conductor (merge-world.ts), for tests that follow what it
// says to every place it can end up. Its claude is made once that world's folder is known.
import { join } from "node:path";
import type { CheckPlan } from "../engine/src/review/check-answer.ts";
import { freshAgent } from "../engine/src/review/fresh-agent.ts";
import type { Reviewer, ReviewInput } from "../engine/src/review/port.ts";
import { both } from "./check-world.ts";
import { type CheckerScript, checkerBin } from "./fake-checker.ts";
import { type MergeWorld, mergeWorld } from "./merge-world.ts";
import { answersAll, foundLines, type WorldOptions } from "./review-world.ts";

/** What only the engine's own machine holds of a check: its room, and the pretend claude's script. */
export const PRIVATE = ["checks", "checker"];

/** The script with a check, too, for what the last failed check found: a greeting again, on both versions. */
function checksAll(script: CheckerScript, input: ReviewInput): CheckerScript {
  const { checks = [], files } = script.plan as CheckPlan;
  const last = checks.at(-1);
  const more = foundLines(input).map((criterion) => ({ id: `K9${criterion.slice(1)}`, criterion }));
  if (!last || !more.length) return script;
  return {
    ...script,
    plan: { files, checks: [...checks, ...more.map((one) => ({ ...last, ...one }))] },
    acts: [...script.acts, ...more.flatMap(({ id }) => both(id))],
    answer: answersAll(script.answer, input),
  };
}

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
    const { command } = await checkerBin(bin, checksAll(script, input));
    return freshAgent({ command, checksDir, env: process.env }).review(input, started);
  };
  const reviewers = [{ name: "fresh-agent", replaces: "claude", review }];
  world = await mergeWorld([], { ...options, reviewers });
  if (Object.keys(files).length) await world.w.push(files);
  return world;
}
