// The benchmark's two arms on one golden case (docs/plans/benchmark-v1.md, "The arms"): what each
// attempt is told and how it is capped. Both get the same model, clone, sandbox, allowed list
// (the conductor's worker list without web tools; push and gh are denied there already) and caps.
//   - istack: iStack's routing picks the effort (high on the retry) and its brief carries the ticket.
//   - control: plain `claude -p` with the ticket, one neutral line and the state of its packages
//     (which iStack's brief says too), Claude Code's default effort, and on the retry only "the
//     previous attempt failed: <reason>".
import type { Attempt, Effort } from "../api.ts";
import { buildBrief } from "../conductor/brief.ts";
import { outbox, prFiles } from "../conductor/claude-worker.ts";
import { decideRoute, type RoutingInput } from "../conductor/route.ts";
import type { GoldenCase } from "./golden.ts";
import type { Arm } from "./results.ts";

/** The arms a run compares; arm (c), shadow routing, comes later. */
export const RUN_ARMS: Arm[] = ["istack", "control"];

/** What the control is asked to do beside the ticket. */
export const controlLine = (box: string) =>
  `Commit your work on the current branch, and write a PR description to ${box}/pr.md.`;

/** What both arms are told of their packages; iStack's brief words it the same (brief.ts). */
export const packagesLine = (packages: string) =>
  `Packages: ${packages} \`pnpm install\` can't run in your sandbox.`;

/** The file whose presence means the attempt asked for a PR. */
export const askedFor = (arm: Arm, log: string) =>
  arm === "control" ? `${outbox(log)}/pr.md` : prFiles(log).body;

/** A case's caps for the whole ticket (all attempts together): its size's budget × hard. */
export interface TicketCaps {
  minutes: number;
  usd: number;
  /** The soft budget the iStack brief states. */
  soft: { minutes: number; usd: number };
}

/** The ticket's caps, from the routing table's budget for its size; null when it has none. */
export function ticketCaps(
  golden: GoldenCase,
  input: RoutingInput,
  hard: number,
): TicketCaps | null {
  const { route } = decideRoute(labels(golden), input);
  if (route.minutes === null || route.usd === null) return null;
  const soft = { minutes: route.minutes, usd: route.usd };
  return { minutes: soft.minutes * hard, usd: soft.usd * hard, soft };
}

function labels(golden: GoldenCase) {
  const known = (value: string) => (value === "unlabelled" ? null : value);
  return {
    type: known(golden.type),
    risk: known(golden.risk),
    size: known(golden.size),
    complexity: known(golden.complexity),
  };
}

/** iStack's effort for the attempt: the routing rules', high on a retry; null for the control. */
export function effortFor(arm: Arm, golden: GoldenCase, input: RoutingInput, retry: boolean) {
  if (arm === "control") return { effort: null, reason: "Claude Code's default effort" };
  const { route } = decideRoute(labels(golden), input, retry);
  return { effort: route.effort as Effort, reason: route.reason };
}

export interface PromptInput {
  arm: Arm;
  attempt: Attempt;
  ticket: string;
  agents: string | null;
  scripts: string[];
  /** What the pre-install did, in words: both arms are told. */
  packages: string;
  hardMultiplier: number;
  /** Why the previous attempt failed, on a retry. */
  previous: string | null;
}

/** What the attempt's claude gets on stdin. */
export function promptFor(input: PromptInput): string {
  const { arm, attempt, ticket } = input;
  if (arm === "control") {
    const retry = input.previous ? `The previous attempt failed: ${input.previous}\n\n` : "";
    return `${retry}${ticket.trim()}\n\n${controlLine(outbox(attempt.log))}\n\n${packagesLine(input.packages)}\n`;
  }
  return buildBrief({
    attempt,
    title: attempt.repo.split("/").at(-1) ?? "",
    body: ticket,
    agents: input.agents,
    hardMultiplier: input.hardMultiplier,
    scripts: input.scripts,
    packages: input.packages,
  });
}
