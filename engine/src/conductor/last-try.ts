// How a ticket's last run ended, in words for the user. The run's own words, which may hold a command
// or a path, stay in its log.
import type { Attempt, LastTry, RoutedTicket, RunOutcome } from "../api.ts";
import type { TicketStore } from "./store.ts";

/** What a failed run's reason means (run.ts, `judge`), first match wins. */
const FAILED: [RegExp, string][] = [
  [/^past its time budget/, "It took longer than it may"],
  [/^past its dollar budget/, "It cost more than it may"],
  [/what looks like a secret/, "What it wrote holds something that looks like a password or a key"],
  [/^couldn't (?:open its|push to|check its) PR/, "Its work couldn't be handed in on GitHub"],
  [/\bdenied: /, "It tried something it isn't allowed to do"],
  [/^it ended without asking for/, "It ended without handing in any work"],
];
const ERROR = "It ended with an error";

const ENDED: Partial<Record<RunOutcome, string>> = {
  orphaned: "iStack closed while it was working",
  unstarted: "iStack couldn't get it started",
  stopped: "You stopped it",
};

function why({ outcome, reason }: Attempt): string {
  const words =
    ENDED[outcome] ?? FAILED.find(([pattern]) => pattern.test(reason ?? ""))?.[1] ?? ERROR;
  return `${words}.`;
}

const WITHOUT_PR: readonly RunOutcome[] = ["failed", "killed", "orphaned", "unstarted", "stopped"];

/** Why a ticket came to the user, when that was its runs failing (run.ts, `nextState`). */
const FAILURES = /^\d+ failed attempts, the most before it comes back to you;/;

/** The run a ticket waits for the user after (LastTry); none when it waits for another reason. */
export function lastTry(store: TicketStore, ticket: RoutedTicket): { last_try?: LastTry } {
  const { repo, number, state, route } = ticket;
  const waits =
    state === "awaiting_approval" || (state === "needs_user" && FAILURES.test(route?.reason ?? ""));
  const last = waits ? store.lastAttempt(repo, number) : undefined;
  if (!last || !WITHOUT_PR.includes(last.outcome) || last.pr !== null) return {};
  const { outcome, usd, log } = last;
  const failures = store.failedAttempts(repo, number);
  return { last_try: { outcome, failures, why: why(last), usd, log } };
}

/** A route's reason with what the user needn't read left out: a sentence, not a list of facts. */
export function plainReason(reason: string): string {
  if (/^sent back by the user\b/.test(reason)) return "It was sent back by the user.";
  if (!FAILURES.test(reason)) return reason;
  const failures = Number.parseInt(reason, 10);
  const times = ["", "once", "twice"][failures] ?? `${failures} times`;
  return `It failed ${times}, so it came back to you.`;
}
