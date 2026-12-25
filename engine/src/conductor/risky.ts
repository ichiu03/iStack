// What makes merging a finished pull request risky, a sentence each, for its page to say in one place
// before the user's yes: by what GitHub shows of it now, else by what was last known.
import { sentence } from "./catch-up-picks.ts";
import type { Readiness } from "./merges.ts";

export interface RiskKnown {
  /** What GitHub shows of it; undefined when it couldn't be read. */
  now: Readiness | undefined;
  /** Its risk label, or what its files make it. */
  risk: string | null;
  /** Why it can't be undone; null when nothing says so. */
  one_way: string | null;
  /** GitHub hasn't been asked about it yet. */
  asking: boolean;
}

const LEVELS: Record<string, string | null> = { low: null, medium: null, high: "it is high risk" };

export function riskyWords({ now, risk, one_way, asking }: RiskKnown): string[] {
  const level = LEVELS[risk ?? ""];
  const unread = asking
    ? "iStack is still reading its changes on GitHub, so there may be more."
    : "iStack couldn't read its changes on GitHub, so there may be more.";
  const why = [
    one_way && `it can't be undone (${one_way})`,
    now?.unsafe ??
      now?.risk.raised ??
      (level === undefined ? "its ticket has no risk label iStack knows" : level),
  ].flatMap((one) => (one ? [sentence(one)] : []));
  return now ? why : [...why, unread];
}
