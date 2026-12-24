// A high-risk ticket is planned before it is built: its first run hands in a plan and builds nothing,
// the user okays that plan or says what to change, and the same agent goes on. What a ticket's next run
// is to do is worked out here alone, from the store, inside the transaction that acts on it. See
// docs/architecture.md, "High risk: a plan first".
import type { PlanView, RoutedTicket, RunOutcome, TicketKey, TicketState } from "../api.ts";
import { settles } from "./clash-turns.ts";
import { plainWhy } from "./last-try.ts";
import type { Plan } from "./plan-rows.ts";
import type { TicketStore } from "./store.ts";
import { queuedTastes } from "./taste.ts";

/** The most a run that plans may use, whatever the ticket's own budget: it is stopped there. */
const PLAN = { minutes: 15, usd: 3 };

/** How a run that planned ended by itself: no try at the ticket's work. */
export const PLANNED: readonly RunOutcome[] = ["planned", "unplanned"];

/** What a ticket needs next: a plan, the user's okay to the one it has, or its work done. */
export type PlanStep = "plan" | "okay" | "build";

type Rated = TicketKey & Pick<RoutedTicket, "risk">;

/**
 * Whether what is next on the ticket needs a plan: it is high risk, by its label or by what a pull request of
 * it changed. Not a last look, which builds nothing, nor an answer the user picked: they just said what they
 * want, and it goes through the same checks and the same yes to merge. Nor the settling of a clash, which
 * the yes to the plan covers.
 */
function needsPlan(store: TicketStore, ticket: Rated): boolean {
  const { repo, number, risk } = ticket;
  if (risk !== "high" && store.raisedRisk(repo, number) === null) return false;
  return !(
    store.lastLook(repo, number) ||
    queuedTastes(store, ticket).length ||
    settles(store, ticket)
  );
}

/**
 * What the ticket's next run may do. An okay is for one plan of the ticket as it was then, so another
 * title, text or label, or a change the user asked for, needs another plan.
 */
export function planStep(store: TicketStore, ticket: Rated): PlanStep {
  const { repo, number } = ticket;
  if (!needsPlan(store, ticket)) return "build";
  const plan = store.plan(repo, number);
  if (!plan?.same || plan.asked !== null) return "plan";
  return plan.okayed ? "build" : "okay";
}

/**
 * What the ticket's next run may use: its route's budget, or for one that only plans at most what comes to a
 * plan's once `hard` (`hard_multiplier`), past which any run is stopped, is added to it.
 */
export function nextBudget(store: TicketStore, ticket: RoutedTicket, hard: number) {
  const [minutes, usd] = [ticket.route?.minutes as number, ticket.route?.usd as number];
  if (planStep(store, ticket) !== "plan") return { minutes, usd };
  return { minutes: Math.min(minutes, PLAN.minutes / hard), usd: Math.min(usd, PLAN.usd / hard) };
}

/** What of the plan step the user approves with the ticket, for its version; none for no plan. */
export function planPart(store: TicketStore, ticket: Rated): string[] {
  const step = planStep(store, ticket);
  if (step === "build") return [];
  return step === "plan" ? [step] : [`plan ${store.plan(ticket.repo, ticket.number)?.attempt}`];
}

/** Notes the user's okay to the plan their yes is for, if it is for one. */
export function okayPlan(store: TicketStore, ticket: RoutedTicket): void {
  const { repo, number } = ticket;
  const plan = planStep(store, ticket) === "okay" && store.plan(repo, number);
  if (plan) store.okayPlan({ repo, number, attempt: plan.attempt });
}

/**
 * Moves on a ticket whose run planned and ended by itself: it waits for the user, whose yes was only for
 * that plan. This is the one place a plan starts to wait: autopilot will okay it and queue its build here.
 */
export function afterPlan(store: TicketStore, { repo, number }: TicketKey, now: Date): void {
  store.dropYes({ repo, number });
  store.setState(repo, number, "awaiting_approval", now);
}

/** The states in which a ticket's plan is still to be made, okayed or built. */
const BEFORE: readonly TicketState[] = ["awaiting_approval", "approved", "running"];

/** What a ticket's next run, or the one going on, is to do with its plan. */
function viewStep(store: TicketStore, ticket: RoutedTicket, okayed: boolean): PlanView["step"] {
  const going = ticket.state === "running" && store.attempts(ticket.repo, ticket.number).at(-1);
  const plans = going ? store.isPlanRun(going) : planStep(store, ticket) === "plan";
  if (plans) return "plans";
  return okayed ? "okayed" : "waits";
}

/** Why the run that handed in the plan was stopped before it ended, for the user to read; none for one that wasn't. */
function cutShort(store: TicketStore, { repo, number }: TicketKey, { attempt }: Plan) {
  const run = store.attempts(repo, number).find((one) => one.attempt === attempt);
  if (!run?.reason) return {};
  return { cut_short: plainWhy(run.reason) ?? "Something went wrong while it was working." };
}

/** The plan as the user reads it, with whose it is. */
function shownPlan(store: TicketStore, ticket: TicketKey, plan: Plan | undefined) {
  if (!plan?.same) return { words: null, asked: null, ...(plan && { changed: true as const }) };
  const { words, asked, thrownAway, attempt } = plan;
  const by = store.agentName({ ...ticket, attempt });
  const flags = { ...(thrownAway && { thrown_away: true as const }), ...(by && { by }) };
  return { words, asked, ...cutShort(store, ticket, plan), ...flags };
}

/** Where a waiting, queued or running ticket stands with its plan; none for one that needs none. */
export function planView(store: TicketStore, ticket: RoutedTicket): { plan?: PlanView } {
  const { repo, number, state } = ticket;
  if (!BEFORE.includes(state) || !needsPlan(store, ticket)) return {};
  const plan = store.plan(repo, number);
  const raised = store.raisedRisk(repo, number);
  const step = viewStep(store, ticket, plan?.okayed === true);
  return { plan: { step, ...shownPlan(store, ticket, plan), ...(raised && { raised }) } };
}
