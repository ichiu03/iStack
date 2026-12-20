// The approval view: the conductor's tickets waiting for the user's approval, approved, running
// (with the end of the run's log), in review, or sent back to them. Every change goes through the
// engine, then the view shows the queue as the engine has it, so a refused change (the ticket
// moved meanwhile) shows the ticket as it really is. While a run goes, the view refreshes itself.
import type {
  AgentChoice,
  ApprovalQueue,
  Effort,
  RoutedTicket,
  Runs,
  RunView,
  TicketKey,
  WaitingTicket,
} from "../../engine/src/api.ts";

// api.ts's EFFORTS, restated: the sandboxed window can't load api.ts, which needs Node.
const EFFORTS: readonly Effort[] = ["low", "medium", "high"];

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const box = byId("approvals") as HTMLFieldSetElement;
const hint = byId("approvals-hint");
const awaiting = byId("awaiting");
const approved = byId("approved");
const needsUser = byId("needs-user");
const running = byId("running");
const inReview = byId("in-review");
/** How often the view refreshes while a run goes. */
const POLL_MS = 2_000;
let poll: ReturnType<typeof setTimeout> | undefined;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const made = Object.assign(document.createElement(tag), props);
  made.append(...children);
  return made;
}

/** Something that went partly right: its message says what happened, whole. */
class PartlyDone extends Error {}

/** The engine's own words for a refusal, without the IPC and HTTP wrapping around them. */
function why(error: unknown): string {
  const text = (error as Error).message;
  const body = /Engine answered \d+: (\{.*\})$/.exec(text)?.[1];
  if (!body) return text;
  try {
    return (JSON.parse(body) as { error?: string }).error ?? text;
  } catch {
    return text;
  }
}

/** Runs `work`, then shows the engine's queue, whether `work` succeeded or not. */
async function act(doing: string, work: () => Promise<unknown>): Promise<void> {
  box.disabled = true;
  box.dataset.state = "busy";
  hint.textContent = "";
  try {
    await work();
  } catch (error) {
    hint.textContent =
      error instanceof PartlyDone ? error.message : `Couldn't ${doing}: ${why(error)}`;
  }
  try {
    await refresh();
    box.dataset.state = "ready";
  } catch (error) {
    hint.textContent = `Couldn't load the approval queue: ${why(error)}`;
    box.dataset.state = "error";
  }
  box.disabled = false;
}

const keyOf = ({ repo, number }: RoutedTicket): TicketKey => ({ repo, number });

function button(label: string, ticket: RoutedTicket, onClick: () => void): HTMLButtonElement {
  const made = element("button", { type: "button", textContent: label });
  made.setAttribute("aria-label", `${label} #${ticket.number}`);
  made.addEventListener("click", onClick);
  return made;
}

/** The ticket's number and title, linked to its issue, marked when the issue isn't open. */
function title(ticket: RoutedTicket): HTMLElement {
  const href = `https://github.com/${ticket.repo}/issues/${ticket.number}`;
  const text = `#${ticket.number} ${ticket.title}`;
  const line = element("div", {}, element("a", { href, target: "_blank", textContent: text }));
  if (ticket.github !== "open") {
    line.append(element("span", { className: "mark", textContent: `issue ${ticket.github}` }));
  }
  return line;
}

function item(ticket: RoutedTicket, ...content: HTMLElement[]): HTMLLIElement {
  const made = element("li", { className: "ticket" }, title(ticket), ...content);
  made.dataset.number = String(ticket.number);
  return made;
}

const reason = (ticket: RoutedTicket) =>
  element("p", { className: "hint", textContent: ticket.route?.reason ?? "" });

/** The start of the issue's body: what a worker would be told, which anyone can edit. */
const excerpt = (ticket: WaitingTicket) =>
  element("blockquote", {
    className: "excerpt",
    textContent: ticket.excerpt || "(the issue has no body)",
    ariaLabel: `Issue #${ticket.number} says`,
  });

const budget = (ticket: RoutedTicket) => `${ticket.route?.minutes} min, $${ticket.route?.usd}`;

function picker(label: string, ticket: RoutedTicket, options: HTMLOptionElement[]) {
  const select = element("select", {}, ...options);
  select.setAttribute("aria-label", `${label} for #${ticket.number}`);
  return select;
}

/** The agents and models the ticket may go to; its current pick, even if it can't take work now. */
function agentPicker(ticket: RoutedTicket, choices: AgentChoice[]): HTMLSelectElement {
  const { agent, model } = ticket.route ?? {};
  const options = choices.map((one) =>
    element("option", {
      value: `${one.agent}/${one.model}`,
      textContent: `${one.agent}/${one.model} (${one.id})`,
      selected: one.agent === agent && one.id === model,
    }),
  );
  if (!options.some((one) => one.selected)) {
    const text = `${agent} (${model}), can't take work now`;
    options.unshift(element("option", { textContent: text, selected: true, disabled: true }));
  }
  const select = picker("Agent", ticket, options);
  select.addEventListener("change", () => {
    const [to = "", key = ""] = select.value.split("/");
    act(`reassign #${ticket.number}`, () => window.istack.reassign(keyOf(ticket), to, key));
  });
  return select;
}

function effortPicker(ticket: RoutedTicket): HTMLSelectElement {
  const options = EFFORTS.map((one) =>
    element("option", { value: one, textContent: one, selected: one === ticket.route?.effort }),
  );
  const select = picker("Effort", ticket, options);
  select.addEventListener("change", () => {
    const effort = select.value as Effort;
    act(`change #${ticket.number}'s effort`, () =>
      window.istack.setTicketEffort(keyOf(ticket), effort),
    );
  });
  return select;
}

function waitingItem(ticket: WaitingTicket, choices: AgentChoice[]): HTMLLIElement {
  const route = element(
    "div",
    { className: "route" },
    agentPicker(ticket, choices),
    effortPicker(ticket),
    element("span", { textContent: `budget ${budget(ticket)}` }),
  );
  // Approves the route shown here: the engine refuses if it changed since.
  const approve = button("Approve", ticket, () =>
    act(`approve #${ticket.number}`, () => window.istack.approve(keyOf(ticket), ticket.version)),
  );
  approve.disabled = ticket.github !== "open"; // the engine refuses it too
  const sendBack = button("Send back", ticket, () =>
    act(`send #${ticket.number} back`, () => window.istack.sendBack(keyOf(ticket))),
  );
  const actions = element("div", { className: "actions" }, approve, sendBack);
  // Why this agent and not the others, in plain words; then the routing facts.
  const why = element("p", { className: "why", textContent: ticket.why });
  return item(ticket, excerpt(ticket), route, why, reason(ticket), actions);
}

function approvedItem(ticket: RoutedTicket): HTMLLIElement {
  const { agent, model, effort } = ticket.route ?? {};
  const text = `${agent} (${model}), effort ${effort}, budget ${budget(ticket)}`;
  // Starts the worker; the engine refuses at the agent's concurrency or the daily cap.
  const run = button("Run", ticket, () =>
    act(`run #${ticket.number}`, () => window.istack.dispatch(keyOf(ticket))),
  );
  const unapprove = button("Un-approve", ticket, () =>
    act(`un-approve #${ticket.number}`, () => window.istack.unapprove(keyOf(ticket))),
  );
  const route = element("div", { className: "route", textContent: text });
  return item(ticket, route, element("div", { className: "actions" }, run, unapprove));
}

/** Where an in-review ticket's AI review stands, in a line. */
function reviewLine({ review }: RunView): string {
  if (!review) return "Review: waits for CI on the PR's latest commit";
  const { verdict, adapter, head, done, notes } = review;
  if (!verdict) return `Review: ${adapter} is reviewing ${head.slice(0, 7)}`;
  const why = notes.join("; ");
  if (!done) return `Review: ship on ${head.slice(0, 7)}. Not done yet: ${why || "checking"}`;
  return `Review: ship on ${head.slice(0, 7)}, ready for you${why && `, but look at: ${why}`}`;
}

/** A ticket with its latest run: what it costs so far, how it ended, and the end of its log. */
function runItem(view: RunView): HTMLLIElement {
  const { attempt } = view;
  const facts = [
    `${attempt.agent} (${attempt.model}), effort ${attempt.effort}, attempt ${attempt.attempt}`,
    `$${attempt.usd.toFixed(2)} of $${attempt.usd_budget}`,
    attempt.pr ? `PR #${attempt.pr}` : attempt.branch,
  ];
  const route = element("div", { className: "route", textContent: facts.join(", ") });
  const log = element("pre", { className: "log", textContent: view.log_tail.join("\n") });
  log.setAttribute("aria-label", `Log for #${view.number}`);
  const hints = [attempt.reason, view.state === "in_review" ? reviewLine(view) : null]
    .filter((text) => text !== null)
    .map((text) => element("p", { className: "hint", textContent: text }));
  return item(view, route, ...hints, log);
}

/** A ticket sent to the user; Requeue (once its issue is fixed) syncs and routes it again. */
function needsUserItem(ticket: RoutedTicket): HTMLLIElement {
  if (ticket.github !== "open") return item(ticket, reason(ticket));
  const requeue = button("Requeue", ticket, () =>
    act(`requeue #${ticket.number}`, async () => {
      await window.istack.requeue(keyOf(ticket));
      try {
        await window.istack.sync();
      } catch (error) {
        const failed = `the sync after it failed: ${why(error)}`;
        throw new PartlyDone(`Requeued #${ticket.number}, but ${failed}`);
      }
    }),
  );
  return item(ticket, reason(ticket), element("div", { className: "actions" }, requeue));
}

function show(queue: ApprovalQueue, runs: Runs): void {
  awaiting.replaceChildren(...queue.awaiting_approval.map((t) => waitingItem(t, queue.choices)));
  approved.replaceChildren(...queue.approved.map(approvedItem));
  running.replaceChildren(...runs.running.map(runItem));
  inReview.replaceChildren(...runs.in_review.map(runItem));
  needsUser.replaceChildren(...queue.needs_user.map(needsUserItem));
}

/** Shows the queue and runs as the engine has them; while a run goes, again in a moment. */
async function refresh(): Promise<void> {
  const [queue, runs] = await Promise.all([window.istack.queue(), window.istack.runs()]);
  show(queue, runs);
  clearTimeout(poll);
  if (runs.running.length > 0) {
    poll = setTimeout(() => {
      if (!box.disabled) refresh().catch(() => {}); // the next action shows any error
    }, POLL_MS);
  }
}

/** Shows the queue as the engine has it now; called once the engine is connected. */
export const loadApprovals = () => act("load the approval queue", async () => {});

byId("sync").addEventListener("click", () => act("sync", window.istack.sync));
