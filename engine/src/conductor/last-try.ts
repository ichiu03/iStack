// How a ticket's last run ended, in words for the user. The run's own words, which may hold a command
// or a path, stay in its log.
import type { LastTry, Route, RoutedTicket, RunOutcome } from "../api.ts";
import type { TicketStore } from "./store.ts";

const ERROR = "It ended with an error";

/**
 * What the reasons the engine writes mean (run.ts, `judge`), first match wins. What a run was denied
 * is said only of one that ended by itself with nothing to show: another was ended by something else.
 */
const MEANS: [RegExp, string][] = [
  [/^you stopped it$/, "You stopped it"],
  [/^the engine stopped/, "iStack closed while it was working"],
  [/^couldn't start: /, "iStack couldn't get it started"],
  [/^past its time budget/, "It took longer than it may"],
  [/^past its dollar budget/, "It cost more than it may"],
  [/^(?:claude exited with|the run ended in an error) /, ERROR],
  [
    /^couldn't check its PR /,
    "Its pull request is open, but iStack couldn't check it for passwords and keys",
  ],
  [
    /^(?:couldn't (?:open its|push to) PR|its PR #\d+ ).*what looks like a secret/s,
    "What it wrote holds something that looks like a password or a key",
  ],
  [/^couldn't (?:open its|push to) PR/, "Its work couldn't be handed in on GitHub"],
  [
    /^it ended without asking for (?:a PR|its fixes to be pushed); denied: /,
    "It tried something it isn't allowed to do",
  ],
  [/^it ended without asking for /, "It ended without handing in any work"],
  // Whatever else it says, it holds a command.
  [/\bCommand failed\b|; denied: /, ERROR],
];

/** Why a run ended, by its reason, in a sentence; none when it isn't one the engine writes. */
export function plainWhy(reason: string | null): string | undefined {
  const words = MEANS.find(([pattern]) => pattern.test(reason ?? ""))?.[1];
  return words && `${words}.`;
}

const WITHOUT_PR: readonly RunOutcome[] = ["failed", "killed", "orphaned", "unstarted", "stopped"];

/** Why a ticket came to the user as its run ended (run.ts, `nextState`): its runs kept failing, ... */
const FAILURES = /^\d+ failed attempts, the most before it comes back to you;/;
/** ... or it would be tried again, but nothing can take it. A route with an agent may say this too. */
const RETRY = /^retry after attempt /;

/** The run a ticket waits for the user after (LastTry); none when it waits for another reason. */
export function lastTry(store: TicketStore, ticket: RoutedTicket): { last_try?: LastTry } {
  const { repo, number, state, route } = ticket;
  const reason = route?.reason ?? "";
  const cameBack = FAILURES.test(reason) || RETRY.test(reason);
  const waits = state === "awaiting_approval" || (state === "needs_user" && cameBack);
  const last = waits ? store.lastAttempt(repo, number) : undefined;
  if (!last || !WITHOUT_PR.includes(last.outcome) || last.pr !== null) return {};
  const { outcome, usd, log } = last;
  const failures = store.failedAttempts(repo, number);
  return { last_try: { outcome, failures, why: plainWhy(last.reason) ?? `${ERROR}.`, usd, log } };
}

/** A route's reason with what the user needn't read left out: a sentence, not a list of facts. */
export function plainReason({ agent, reason }: Pick<Route, "agent" | "reason">): string {
  if (/^sent back by the user\b/.test(reason)) return "It was sent back by the user.";
  if (RETRY.test(reason) && agent === null) return "No agent can take it now.";
  if (!FAILURES.test(reason)) return reason;
  const failures = Number.parseInt(reason, 10);
  const times = ["", "once", "twice"][failures] ?? `${failures} times`;
  return `It failed ${times}, so it came back to you.`;
}
