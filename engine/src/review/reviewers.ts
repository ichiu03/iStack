// The reviewers this engine can run: one adapter each (the reviewer port, port.ts). Adding one means
// its adapter here; `review.adapter` in `.istack/agents.yaml` names the one that runs. Nothing
// in the conductor changes. The old reader (claude.ts) judges only the benchmark's attempts now
// (bench/judge.ts). The fake one (fake.ts) is not here: it would pass every PR.
import { type FreshAgentOptions, freshAgent } from "./fresh-agent.ts";
import type { Reviewer } from "./port.ts";

export const reviewers = (options: FreshAgentOptions): readonly Reviewer[] => [freshAgent(options)];

/** The reviewer a setting names: by its own name, or by that of the one it took over from. */
export const reviewerNamed = (all: readonly Reviewer[], name: string): Reviewer | undefined =>
  all.find((one) => one.name === name) ?? all.find((one) => one.replaces === name);
