// Whether the group of fresh agents that checks high-risk work has passed a pull request. iStack has no
// such group yet (docs/plans/istack-plus-pstack-build.md, 7.5), so the answer is always no, and
// high-risk work waits for the user with autopilot on too. One agent's pass is never the group's.
import type { TicketKey } from "../api.ts";
import type { TicketStore } from "./store.ts";

/** One commit of a ticket's pull request. */
export type GroupHead = TicketKey & { pr: number; head: string };

/** Has the group passed this commit? */
export const groupPassed = (_store: TicketStore, _of: GroupHead): boolean => false;

/** What a high-risk pull request that autopilot covers says besides that it is high risk. */
export const NO_GROUP = ", and iStack has no group of fresh agents yet that could pass it for you";
