// The reviewers this engine can run: one adapter each (the reviewer port, port.ts). Adding one means
// its adapter here; `review.adapter` in `.istack/agents.yaml` names the one that runs. Nothing
// in the conductor changes. The fake one (fake.ts) is not here: it would pass every PR.
import { type ClaudeOptions, claudeReviewer } from "./claude.ts";
import type { Reviewer } from "./port.ts";

export const reviewers = (options: ClaudeOptions): readonly Reviewer[] => [claudeReviewer(options)];
