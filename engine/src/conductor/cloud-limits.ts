// What one run in the cloud may use at most, fixed as it starts: time and money the Mac can't count as they
// go, since only the run's own agent says what it used. It counts at all of it toward the daily limit from
// its start. Runs on the Mac have no limit but that daily one (pause.ts). This goes once a run in the cloud
// sends its work back as it goes (docs/plans/istack-plus-pstack-big-pr.md).
import type { RoutedTicket } from "../api.ts";
import { planStep } from "./plan.ts";
import type { TicketStore } from "./store.ts";

export interface CloudLimits {
  minutes: number;
  usd: number;
}

const SMALL: CloudLimits = { minutes: 67.5, usd: 15 };
const USUAL: CloudLimits = { minutes: 180, usd: 37.5 };
/** For one that builds nothing: a plan, or the last look. */
const READS: CloudLimits = { minutes: 15, usd: 3 };

/** What the ticket's next run may use in the cloud. */
export function cloudLimits(store: TicketStore, ticket: RoutedTicket): CloudLimits {
  const looks = store.lastLook(ticket.repo, ticket.number) !== undefined;
  if (looks || planStep(store, ticket) === "plan") return READS;
  return ticket.size === "S" ? SMALL : USUAL;
}
