// The approval view: the conductor's tickets as cards along the line's stations (waiting for the
// user's approval, approved, running with the end of the run's log, in review) and off it (sent
// back to the user), with an inspector for the selected one. Every change goes through the
// engine, then the view shows the queue as the engine has it, so a refused change (the ticket
// moved meanwhile) shows the ticket as it really is. While a run goes, the view refreshes itself.
// Keys: J and K move the selection, A approves, S sends back, Z undoes the last of those.
import type {
  AgentChoice,
  ApprovalQueue,
  Effort,
  ReviewsState,
  RoutedTicket,
  Runs,
  RunView,
  StoppedTicket,
  TicketKey,
  WaitingTicket,
} from "../../engine/src/api.ts";
import { element } from "./dom.ts";
import { inspect, LISTS, type ListName, type Shown, STATION, stamp } from "./inspector.ts";

// api.ts's EFFORTS, restated: the sandboxed window can't load api.ts, which needs Node.
const EFFORTS: readonly Effort[] = ["low", "medium", "high"];

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const box = byId("approvals") as HTMLFieldSetElement;
const hint = byId("approvals-hint");
const inspector = byId("inspector");
const toast = byId("toast");
const toastText = byId("toast-text");
const undoButton = byId("undo") as HTMLButtonElement;
/** How often the view refreshes while a run goes. */
const POLL_MS = 2_000;
/** How long a toast stays up. */
const TOAST_MS = 6_000;
let poll: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;

/** Every ticket shown, by number, and the one selected. */
let shown = new Map<number, Shown>();
let selected: number | undefined;
/** Set when an action starts with focus in the view, so the selected card gets it back after. */
let keepFocus = false;
/** How to take back the last approve, send back or un-approve, and what it says when done. */
let undoLast: { number: number; back: string; run: () => Promise<unknown> } | undefined;
/** The latest queue, for the version an undone un-approve approves again. */
let queueNow: ApprovalQueue | undefined;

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

/** Runs `work`, then shows the engine's queue, whether `work` succeeded or not; true if it did. */
async function act(doing: string, work: () => Promise<unknown>): Promise<boolean> {
  keepFocus ||= box.contains(document.activeElement);
  box.disabled = true;
  box.dataset.state = "busy";
  hint.textContent = "";
  let done = true;
  try {
    await work();
  } catch (error) {
    done = false;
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
  if (keepFocus) selectedCard()?.focus({ preventScroll: true });
  keepFocus = false;
  return done;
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
  const line = element(
    "div",
    { className: "tt" },
    element("a", { href, target: "_blank", textContent: text }),
  );
  if (ticket.github !== "open") {
    line.append(element("span", { className: "mark", textContent: `issue ${ticket.github}` }));
  }
  return line;
}

/** The ticket's labels as chips: type, risk and size, the ones it has. */
function chips(ticket: RoutedTicket): HTMLElement {
  const row = element("div", { className: "chips" });
  const risk = ticket.risk ? `${ticket.risk} risk` : null;
  for (const text of [ticket.type, risk, ticket.size ? `size ${ticket.size}` : null]) {
    if (text) row.append(element("span", { className: "chip", textContent: text }));
  }
  if (ticket.risk === "high") row.lastElementChild?.classList.add("hard");
  return row;
}

function item(ticket: RoutedTicket, ...content: HTMLElement[]): HTMLLIElement {
  const made = element("li", { className: "ticket" }, title(ticket), chips(ticket), ...content);
  made.dataset.number = String(ticket.number);
  return made;
}

const reason = (ticket: RoutedTicket) =>
  element("p", { className: "hint reason-line", textContent: ticket.route?.reason ?? "" });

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

/** Up for a few seconds at the bottom of the window; with Undo when the action can be undone. */
function say(text: string, undoable: boolean): void {
  toastText.textContent = text;
  undoButton.hidden = !undoable;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), TOAST_MS);
}

/** The waiting ticket that opens once `number` leaves the queue: the next one, else the one before. */
function nextWaiting(number: number): number | undefined {
  const waiting = [...shown.values()].filter((one) => one.list === "awaiting");
  const at = waiting.findIndex((one) => one.ticket.number === number);
  return (waiting[at + 1] ?? waiting[at - 1])?.ticket.number;
}

/** Approves or sends back a waiting ticket, stamping it, then opens the next one waiting. */
async function decide(ticket: WaitingTicket, approve: boolean): Promise<void> {
  const { number } = ticket;
  if (selected === number) stamp(inspector, approve);
  selected = nextWaiting(number) ?? number;
  const done = approve
    ? await act(`approve #${number}`, () => window.istack.approve(keyOf(ticket), ticket.version))
    : await act(`send #${number} back`, () => window.istack.sendBack(keyOf(ticket)));
  if (!done) {
    select(number);
    return;
  }
  const back = `#${number} is back in ${STATION.awaiting}`;
  undoLast = approve
    ? { number, back, run: () => window.istack.unapprove(keyOf(ticket)) }
    : { number, back, run: () => requeueAndSync(ticket) };
  say(approve ? `Approved #${number}.` : `Sent #${number} back to Alfred.`, true);
}

function waitingItem(ticket: WaitingTicket, choices: AgentChoice[]): HTMLLIElement {
  const route = element(
    "div",
    { className: "route" },
    agentPicker(ticket, choices),
    effortPicker(ticket),
    element("span", { className: "budget", textContent: `budget ${budget(ticket)}` }),
  );
  // Approves the route shown here: the engine refuses if it changed since.
  const approve = button("Approve", ticket, () => decide(ticket, true));
  approve.className = "go";
  approve.dataset.key = "a";
  approve.disabled = ticket.github !== "open"; // the engine refuses it too
  const sendBack = button("Send back", ticket, () => decide(ticket, false));
  sendBack.dataset.key = "s";
  const actions = element("div", { className: "actions" }, approve, sendBack);
  // Why this agent and not the others, in plain words; then the routing facts.
  const plain = element("p", { className: "why", textContent: ticket.why });
  return item(ticket, excerpt(ticket), route, plain, reason(ticket), actions);
}

async function unapprove(ticket: RoutedTicket): Promise<void> {
  const { number } = ticket;
  const done = await act(`un-approve #${number}`, () => window.istack.unapprove(keyOf(ticket)));
  if (!done) return;
  undoLast = {
    number,
    back: `#${number} is approved again`,
    run: () => {
      const now = queueNow?.awaiting_approval.find((one) => one.number === number);
      return window.istack.approve(keyOf(ticket), now?.version ?? "");
    },
  };
  say(`Un-approved #${number}. It's back in ${STATION.awaiting}.`, true);
}

function approvedItem(ticket: RoutedTicket): HTMLLIElement {
  const { agent, model, effort } = ticket.route ?? {};
  const text = `${agent} (${model}), effort ${effort}, budget ${budget(ticket)}`;
  // Starts the worker; the engine refuses at the agent's concurrency or the daily cap.
  const run = button("Run", ticket, () =>
    act(`run #${ticket.number}`, () => window.istack.dispatch(keyOf(ticket))),
  );
  run.className = "go";
  const unapproveButton = button("Un-approve", ticket, () => unapprove(ticket));
  const route = element("div", { className: "route", textContent: text });
  return item(ticket, route, element("div", { className: "actions" }, run, unapproveButton));
}

/** Where an in-review ticket's AI review stands, in a line. */
function reviewLine({ review, review_wait }: RunView, { state }: ReviewsState): string {
  if (!review && state !== "on") return `Review: automatic reviews are ${state}`;
  if (!review)
    return `Review: waits${review_wait ? `: ${review_wait}` : " for CI on the PR's latest commit"}`;
  const { verdict, adapter, head, done, notes } = review;
  if (!verdict) return `Review: ${adapter} is reviewing ${head.slice(0, 7)}`;
  const why = notes.join("; ");
  if (!done) return `Review: ship on ${head.slice(0, 7)}. Not done yet: ${why || "checking"}`;
  return `Review: ship on ${head.slice(0, 7)}, ready for you${why && `, but look at: ${why}`}`;
}

/** A ticket with its latest run: what it costs so far, how it ended, and the end of its log. */
function runItem(view: RunView, reviews: ReviewsState): HTMLLIElement {
  const { attempt } = view;
  const facts = [
    `${attempt.agent} (${attempt.model}), effort ${attempt.effort}, attempt ${attempt.attempt}`,
    `$${attempt.usd.toFixed(2)} of $${attempt.usd_budget}`,
    attempt.pr ? `PR #${attempt.pr}` : attempt.branch,
  ];
  const route = element("div", { className: "route", textContent: facts.join(", ") });
  // Every line of the tail, drawn from the bottom up, so the card shows the latest few.
  const log = element("pre", { className: "log" });
  log.append(
    ...view.log_tail.map((line) => element("span", { className: "ln", textContent: `${line}\n` })),
  );
  log.setAttribute("aria-label", `Log for #${view.number}`);
  const hints = [attempt.reason, view.state === "in_review" ? reviewLine(view, reviews) : null]
    .filter((text) => text !== null)
    .map((text) => element("p", { className: "hint", textContent: text }));
  return item(view, route, ...hints, log);
}

/** Requeues a ticket sent to the user, then syncs, which routes it again. */
async function requeueAndSync(ticket: RoutedTicket): Promise<void> {
  await window.istack.requeue(keyOf(ticket));
  try {
    await window.istack.sync();
  } catch (error) {
    const failed = `the sync after it failed: ${why(error)}`;
    throw new PartlyDone(`Requeued #${ticket.number}, but ${failed}`);
  }
}

/** A ticket sent to the user; Requeue (once its issue is fixed) syncs and routes it again. */
function needsUserItem(ticket: StoppedTicket, reviews: ReviewsState): HTMLLIElement {
  if (ticket.github !== "open") return item(ticket, reason(ticket));
  const requeue = button("Requeue", ticket, () =>
    act(`requeue #${ticket.number}`, () => requeueAndSync(ticket)),
  );
  const actions = element("div", { className: "actions" }, requeue);
  // The engine refuses while reviews are off, and once the PR isn't open; requeueing starts the
  // ticket afresh instead.
  if (ticket.pr && reviews.state !== "off") {
    const again = () => window.istack.reviewAgain(keyOf(ticket));
    const doing = `send #${ticket.number} back to review`;
    actions.append(button("Review again", ticket, () => act(doing, again)));
  }
  return item(ticket, reason(ticket), actions);
}

const cards = () => [...box.querySelectorAll<HTMLLIElement>("li.ticket")];
const selectedCard = () => box.querySelector<HTMLLIElement>(`li.ticket[data-number="${selected}"]`);

/** Selects a ticket: its card is marked and is the one Tab reaches, and the inspector shows it. */
function select(number: number | undefined): void {
  selected = number;
  for (const card of cards()) {
    const on = card.dataset.number === String(number);
    card.tabIndex = on ? 0 : -1;
    if (on) card.setAttribute("aria-current", "true");
    else card.removeAttribute("aria-current");
  }
  inspect(inspector, number === undefined ? undefined : shown.get(number));
}

const OFF = "To turn them on, set enabled: true under review: in .istack/agents.yaml.";

/** Says when the engine won't review on its own, and why, above the tickets in review. */
function showReviews({ state, why: reason }: ReviewsState): void {
  byId("reviews").hidden = state === "on";
  byId("resume-reviews").hidden = state !== "paused";
  byId("reviews-text").textContent =
    `Automatic reviews are ${state}${reason ? `: ${reason}` : `. ${OFF}`}`;
}

/** Tickets whose station changed since the last look, which arrive with a glow. */
let stations = new Map<number, ListName>();

function show(queue: ApprovalQueue, runs: Runs): void {
  queueNow = queue;
  showReviews(runs.reviews);
  const lists: Record<ListName, Shown[]> = {
    awaiting: queue.awaiting_approval.map((ticket) => ({ list: "awaiting", ticket })),
    approved: queue.approved.map((ticket) => ({ list: "approved", ticket })),
    running: runs.running.map((ticket) => ({ list: "running", ticket })),
    "in-review": runs.in_review.map((ticket) => ({ list: "in-review", ticket })),
    "needs-user": queue.needs_user.map((ticket) => ({ list: "needs-user", ticket })),
  };
  const focused = box.contains(document.activeElement);
  const before = stations;
  shown = new Map();
  stations = new Map();
  for (const name of LISTS) {
    const items = lists[name].map((one) => {
      shown.set(one.ticket.number, one);
      stations.set(one.ticket.number, name);
      const made = card(one, queue.choices, runs.reviews);
      const was = before.get(one.ticket.number);
      if (was && was !== name) made.classList.add("arrive");
      return made;
    });
    byId(name).replaceChildren(...items);
    const count = box.querySelector(`[data-count="${name}"]`) as HTMLElement;
    count.textContent = String(items.length);
  }
  box.querySelector('[data-station="running"]')?.classList.toggle("hot", runs.running.length > 0);
  const first = queue.awaiting_approval[0] ?? [...shown.values()][0]?.ticket;
  select(selected !== undefined && shown.has(selected) ? selected : first?.number);
  if (focused && !box.contains(document.activeElement))
    selectedCard()?.focus({ preventScroll: true });
}

function card(one: Shown, choices: AgentChoice[], reviews: ReviewsState): HTMLLIElement {
  switch (one.list) {
    case "awaiting":
      return waitingItem(one.ticket, choices);
    case "approved":
      return approvedItem(one.ticket);
    case "needs-user":
      return needsUserItem(one.ticket, reviews);
    default:
      return runItem(one.ticket, reviews);
  }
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

/** Moves the selection to the next card (1) or the one before (-1), and focuses it. */
function move(step: number): void {
  const all = cards();
  const at = all.findIndex((one) => one.dataset.number === String(selected));
  const to = all[Math.min(Math.max(at + step, 0), all.length - 1)];
  if (!to) return;
  select(Number(to.dataset.number));
  to.focus({ preventScroll: true });
  to.scrollIntoView({ block: "nearest" }); // smooth unless Reduce Motion (style.css)
}

async function undo(): Promise<void> {
  const last = undoLast;
  if (!last) return;
  undoLast = undefined;
  selected = last.number;
  keepFocus = true;
  const done = await act(`undo for #${last.number}`, last.run);
  if (done) say(`Undone: ${last.back}.`, false);
  else toast.classList.remove("show");
}

/** A plain key, not typed into a field, and not in Settings, Evidence or the Ledger. */
function forTheView(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const target = event.target as HTMLElement;
  return !target.closest(
    "input, select, textarea, [contenteditable], #settings, #evidence-section, #ledger",
  );
}

/** What a key does here, if it is one of the view's shortcuts and nothing is being typed. */
function shortcut(event: KeyboardEvent): (() => void) | undefined {
  if (!forTheView(event)) return undefined;
  const key = event.key.toLowerCase();
  if (key === "j" || key === "k") return () => move(key === "j" ? 1 : -1);
  if (event.repeat || box.disabled) return undefined;
  if (key === "z" && undoLast) return () => void undo();
  // A and S press the selected card's own Approve or Send back, so they do just what a click does.
  const press = selectedCard()?.querySelector<HTMLButtonElement>(`button[data-key="${key}"]`);
  return press && !press.disabled ? () => press.click() : undefined;
}

document.addEventListener("keydown", (event) => {
  const action = shortcut(event);
  if (!action) return;
  event.preventDefault();
  action();
});

// Focus on a card, or on anything in it, selects that ticket.
box.addEventListener("focusin", (event) => {
  const card = (event.target as HTMLElement).closest<HTMLLIElement>("li.ticket");
  if (card && card.dataset.number !== String(selected)) select(Number(card.dataset.number));
});

undoButton.addEventListener("click", () => void undo());

/** Shows the queue as the engine has it now; called once the engine is connected. */
export const loadApprovals = () => act("load the approval queue", async () => {});

byId("resume-reviews").addEventListener("click", () =>
  act("resume reviews", window.istack.resumeReviews),
);
byId("sync").addEventListener("click", () => act("sync", window.istack.sync));
