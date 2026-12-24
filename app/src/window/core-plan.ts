// A high-risk ticket's plan in the window: what its agent wrote, in its own words, what iStack says of
// it, and the box to say what to change. The okay itself is the ticket's Approve.
import type { BoardTicket, PlanView, PlanWords } from "../../../engine/src/api.ts";
import { plainText } from "./core-names.ts";
import { idOf, type State } from "./core-state.ts";
import { changesTaste } from "./core-taste.ts";
import type { Handlers, PlanPart, PlanSection } from "./view.ts";

/** Each part of a plan: its heading, and what is said when its agent left it out. */
const PARTS: { id: keyof PlanWords; label: string; missing: string }[] = [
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

/** What iStack says of it, a line each: why there is one, what became of it, and what it waits for. */
function saysOf({ step, words, changed, thrown_away, raised }: PlanView): string[] {
  const why = raised
    ? `It turned out riskier than its ticket says: ${raised.replace(/\.$/, "")}.`
    : "This is high risk.";
  const lines = [`${step === "okayed" ? "" : `${why} `}${WHERE[step]}`.trim()];
  if (changed) lines.push("The ticket changed since its last plan, so it needs a new one.");
  if (words && thrown_away) {
    lines.push("Its agent changed files while it planned, too. iStack threw those changes away.");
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
  const { asked } = ticket.plan ?? {};
  const what = asked ? "Its agent is changing its plan" : "Its agent is planning it";
  return sentence(`${what}, and changes nothing yet. You see the plan before any work starts`);
};

/** What an approved ticket's note says is about to start. */
export function aboutToStart(ticket: BoardTicket): { done: string; what: string } {
  const { plan } = ticket;
  if (changesTaste(ticket)) return { done: "Your pick is kept.", what: "The change" };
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
