// A high-risk ticket's plan in the window: what its agent wrote, in its own words, what iStack says of
// it, and the box to say what to change. The okay itself is the ticket's Approve.
import type { BoardTicket, PlanView, PlanWords } from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { idOf, type State } from "./core-state.ts";
import { queued } from "./core-taste.ts";
import type { Handlers, PlanPart, PlanSection } from "./view.ts";

/** Each part of a plan: its heading, and what is said when its agent left it out. */
const PARTS: { id: PlanPart["id"]; label: string; missing: string }[] = [
  { id: "changes", label: "What will change", missing: "Its agent didn't say what will change." },
  { id: "breaks", label: "What could break", missing: "Its agent didn't say what could break." },
  {
    ...{ id: "proof", label: "How it will be proven" },
    missing: "Its agent didn't say how it will be proven.",
  },
];

const sentence = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1).replace(/\.$/, "")}.`;

/** Whose plan it is, and which. */
function labelOf({ step, words, by }: PlanView): string {
  if (!words) return "Plan first";
  const whose = by ? `${by}'s plan` : "Its agent's plan";
  return step === "plans" ? `${whose}, before your change` : `${whose}, in its own words`;
}

const WHERE: Record<PlanView["step"], string> = {
  plans: "Nothing is built before you okay a plan.",
  waits: "Nothing is built until you okay this plan.",
  okayed: "You okayed this plan.",
};

/** The same for one that autopilot has built without that okay. */
const SKIPS: Record<PlanView["step"], string> = {
  ...WHERE,
  plans: "Autopilot is on, so it is built without waiting for your okay to the plan.",
  okayed: "Autopilot went on with this plan without waiting for your okay.",
  waits: "Autopilot went on with this plan without your okay. Your yes okays it, and goes on.",
};

/** What iStack says of it, a line each: why there is one, what became of it, and what it waits for. */
function saysOf(plan: PlanView): string[] {
  const { step, words, changed, thrown_away, cut_short, raised, skips = false } = plan;
  const why = raised
    ? `It turned out riskier than its ticket says: ${raised.replace(/\.$/, "")}.`
    : "This is high risk.";
  const first = step === "okayed" && !skips ? [] : [why];
  const lines = [[...first, (skips ? SKIPS : WHERE)[step]].join(" ")];
  if (changed) lines.push("The ticket changed since its last plan, so it needs a new one.");
  if (words && cut_short) {
    lines.push(
      `Its agent was stopped before it was done, so this may not be all of its plan. ${cut_short}`,
    );
  }
  if (words && thrown_away) {
    lines.push("Its agent changed files while it planned, too. iStack doesn't use those changes.");
  }
  if (words?.whole) {
    lines.push("Some of it isn't shown here, such as code. Open the whole plan to read it.");
  }
  return lines;
}

const partsOf = (words: PlanWords): PlanPart[] =>
  PARTS.map(({ id, label, missing }) => {
    const lines = words[id];
    return { id, label, lines, missing: lines.length ? null : missing };
  });

export function planSection(ticket: BoardTicket, state: State): PlanSection | null {
  const { plan } = ticket;
  if (!plan) return null;
  const text = state.planTexts.get(idOf(ticket)) ?? "";
  const busy = state.busy.has(idOf(ticket));
  return {
    label: labelOf(plan),
    says: saysOf(plan).map((line) => plainText(state, line)),
    parts: plan.words ? partsOf(plan.words) : [],
    whole: plan.words?.whole ?? null,
    asked: plan.asked,
    form: plan.step === "waits" ? { text, busy, canSend: !busy && text.trim() !== "" } : null,
  };
}

/** Its agent is at its plan now, not at the work. */
export const planning = ({ state, plan }: BoardTicket): boolean =>
  state === "running" && plan?.step === "plans";

/** What a ticket whose agent plans says of itself; null when it isn't planning. */
export const planningWords = (ticket: BoardTicket): string | null => {
  if (!planning(ticket)) return null;
  const { asked, skips } = ticket.plan ?? {};
  const what = asked ? "Its agent is changing its plan" : "Its agent is planning it";
  const then = skips
    ? "Autopilot is on, so the work starts right after"
    : "You see the plan before any work starts";
  return sentence(`${what}, and changes nothing yet. ${then}`);
};

/** What an approved ticket's note says is about to start. */
export function aboutToStart(ticket: BoardTicket): { done: string; what: string } {
  const { plan } = ticket;
  if (queued(ticket)) return { done: "Your pick is kept.", what: "The change" };
  if (plan?.step !== "plans") return { done: "Approved.", what: "Work" };
  return plan.asked
    ? { done: "Your change is kept.", what: "A new plan" }
    : { done: "Approved.", what: "Its plan" };
}

export interface PlanDeps {
  state: State;
  changed(): void;
  /** The ticket on show. */
  ticket(): BoardTicket | null;
  /** Asks the engine for the change; whether it was taken. */
  ask(ticket: BoardTicket, version: string, text: string): Promise<boolean>;
}

/** The user takes back what they said to a plan: a change they asked for is in its box again. */
export function planUndone(ticket: BoardTicket, state: State): void {
  const { step, asked } = ticket.plan ?? {};
  if (step === "plans" && asked) state.planTexts.set(idOf(ticket), asked);
}

/** What the box's intents do. What is typed for one ticket stays with that one. */
export function planPart({ state, changed, ticket, ask }: PlanDeps) {
  return {
    typePlan: ({ text }) => {
      const on = ticket();
      if (!on) return;
      state.planTexts.set(idOf(on), text);
      changed();
    },
    changePlan: async () => {
      const on = ticket();
      const form = on && planSection(on, state)?.form;
      if (!on || !form?.canSend) return;
      if (await ask(on, on.waiting?.version ?? "", form.text.trim())) {
        state.planTexts.delete(idOf(on));
        state.last = idOf(on);
        changed();
      }
    },
  } satisfies Handlers;
}
