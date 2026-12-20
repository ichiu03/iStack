// The approval view's inspector: the selected ticket read in full. What it asks (for a ticket
// waiting for a yes), why it went where it did, its risk, size, effort and budget, and for a run
// what it has spent and its log. The ticket's controls stay on its card; the keys act on the
// selected one.
import type { RoutedTicket, RunView, StoppedTicket, WaitingTicket } from "../../engine/src/api.ts";
import { element } from "./dom.ts";

/** The view's lists, in the order the line shows them. */
export const LISTS = ["awaiting", "approved", "running", "in-review", "needs-user"] as const;
export type ListName = (typeof LISTS)[number];

/** A ticket as the view shows it, with the list it is in. */
export type Shown =
  | { list: "awaiting"; ticket: WaitingTicket }
  | { list: "approved"; ticket: RoutedTicket }
  | { list: "needs-user"; ticket: StoppedTicket }
  | { list: "running" | "in-review"; ticket: RunView };

/** Each list's name on the line. */
export const STATION: Record<ListName, string> = {
  awaiting: "Needs a yes",
  approved: "Approved",
  running: "Running",
  "in-review": "In review",
  "needs-user": "Needs you",
};

/** Marks a decoration screen readers skip. */
function decor<T extends HTMLElement>(made: T): T {
  made.setAttribute("aria-hidden", "true");
  return made;
}

const label = (text: string) => element("span", { className: "lab", textContent: text });

function testid<T extends HTMLElement>(made: T, id: string): T {
  made.dataset.testid = id;
  return made;
}

/** The agent's initials, for the avatar: claude-code is CC, codex is CO. */
function initials(agent: string | null | undefined): string {
  const parts = (agent ?? "?").split(/[-_ ]/);
  return (parts.length > 1 ? parts.map((part) => part[0]).join("") : (parts[0] ?? "?"))
    .slice(0, 2)
    .toUpperCase();
}

/** One fact per row: its name, then its value; a testid when a test reads it. */
function facts(...rows: [string, string, string?][]): HTMLDListElement {
  const list = element("dl", { className: "facts" });
  for (const [name, value, id] of rows) {
    const shown = element("dd", { textContent: value });
    if (id) testid(shown, id);
    list.append(element("div", {}, element("dt", { textContent: name }), shown));
  }
  return list;
}

/** A box of plain words: why the ticket went where it did, or why it stopped. */
function reasonBox(title: string, text: string, className = "reason", id = "inspector-reason") {
  const words = testid(element("p", { textContent: text || "No reason recorded." }), id);
  return element("div", { className }, label(title), words);
}

/** Where the ticket is along the line's four stations; a ticket sent to the user is off it. */
function where(list: ListName): HTMLElement {
  const at = LISTS.indexOf(list);
  const bar = decor(element("div", { className: "where" }));
  for (let stop = 0; stop < 4; stop++) {
    const off = list === "needs-user" && stop === 0 ? "bar bad" : "bar";
    bar.append(element("i", { className: list !== "needs-user" && stop <= at ? "bar on" : off }));
  }
  return bar;
}

const notSet = (value: string | null | undefined) => value ?? "not set";

function ticketFacts(ticket: RoutedTicket, effort: string | null | undefined) {
  return [
    ["Risk", notSet(ticket.risk), "inspector-risk"],
    ["Size", notSet(ticket.size), "inspector-size"],
    ["Effort", notSet(effort), "inspector-effort"],
  ] as [string, string, string][];
}

/** A routed ticket's case: why it went where it did, then its route and labels, then a tip. */
function routed(ticket: RoutedTicket, tip: string): HTMLElement[] {
  const { agent, model, minutes, usd, effort } = ticket.route ?? {};
  return [
    reasonBox("Why this route", ticket.route?.reason ?? ""),
    facts(["Agent", `${agent} (${model})`], ...ticketFacts(ticket, effort), [
      "Budget",
      `${minutes} min and $${usd}`,
    ]),
    element("p", { className: "tip", textContent: tip }),
  ];
}

function waitingBody(ticket: WaitingTicket): HTMLElement[] {
  const ask = element(
    "section",
    { className: "ask" },
    label("What you're approving"),
    element("p", { textContent: ticket.excerpt || "(the issue has no body)" }),
  );
  const [box, ...rest] = routed(ticket, "Press A to approve, or S to send it back.");
  // The plain words lead the reason box (B's warmth); the routing facts follow, smaller.
  if (box && ticket.why) {
    const plain = testid(
      element("p", { className: "plain", textContent: ticket.why }),
      "inspector-why",
    );
    box.querySelector(".lab")?.after(plain);
  }
  return [ask, ...(box ? [box] : []), ...rest];
}

function runBody(view: RunView, live: boolean): HTMLElement[] {
  const { attempt } = view;
  const track = element("div", { className: "track" });
  // Running is on while it runs, then done; In review is on once it is there.
  const running = element("span", {
    className: live ? "st on" : "st done",
    textContent: "Running",
  });
  const review = element("span", { className: live ? "st" : "st on", textContent: "In review" });
  track.append(running, decor(element("span", { textContent: "→" })), review);
  if (live) track.append(decor(element("span", { className: "live-dot" })));
  const log = element("pre", { className: "ilog" });
  log.setAttribute("aria-label", `Live log for #${view.number}`);
  log.append(
    ...view.log_tail.map((line) => element("span", { className: "ln", textContent: line })),
  );
  // The log first: while it runs, it is what the user came to see.
  const parts = [track, label("Log"), log];
  if (attempt.reason)
    parts.push(reasonBox("How it went", attempt.reason, "reason stop", "inspector-outcome"));
  return [
    ...parts,
    reasonBox("Why this route", view.route?.reason ?? ""),
    facts(
      ["Agent", `${attempt.agent} (${attempt.model}), attempt ${attempt.attempt}`],
      ...ticketFacts(view, attempt.effort),
      ["Spent", `$${attempt.usd.toFixed(2)} of $${attempt.usd_budget}`],
      [attempt.pr ? "PR" : "Branch", attempt.pr ? `#${attempt.pr}` : attempt.branch],
    ),
  ];
}

function body(shown: Shown): HTMLElement[] {
  switch (shown.list) {
    case "awaiting":
      return waitingBody(shown.ticket);
    case "approved":
      return routed(shown.ticket, "Approved. Run starts it when a slot is free.");
    case "needs-user":
      return [
        reasonBox("Why it stopped", shown.ticket.route?.reason ?? "", "reason stop"),
        facts(...ticketFacts(shown.ticket, shown.ticket.route?.effort)),
      ];
    default:
      return runBody(shown.ticket, shown.list === "running");
  }
}

/** Nothing to pick: every ticket is decided, or none has come in yet. */
function inboxZero(): HTMLElement {
  return element(
    "div",
    { className: "zero" },
    decor(element("span", { className: "zero-mark", textContent: "✓" })),
    element("b", { textContent: "All caught up" }),
    element("p", { textContent: "Nothing is waiting for a yes. Sync brings in new tickets." }),
  );
}

/** Shows `shown` in the inspector, or inbox zero when nothing is selected. */
let inspected: number | undefined;

export function inspect(target: HTMLElement, shown: Shown | undefined): void {
  const fresh = shown?.ticket.number !== inspected;
  inspected = shown?.ticket.number;
  if (!shown) {
    target.replaceChildren(inboxZero());
    return;
  }
  const { ticket, list } = shown;
  const agent =
    list === "running" || list === "in-review" ? shown.ticket.attempt.agent : ticket.route?.agent;
  const avatar = decor(element("span", { className: "avatar", textContent: initials(agent) }));
  const inner = element(
    "div",
    { className: fresh ? "insp-in fresh" : "insp-in" },
    decor(element("span", { className: "stamp ok", textContent: "Approved" })),
    decor(element("span", { className: "stamp no", textContent: "Sent back" })),
    element("div", { className: "ihead" }, avatar, label(`#${ticket.number} · ${STATION[list]}`)),
    testid(element("h3", { textContent: ticket.title }), "inspector-title"),
    where(list),
    element("div", { className: "body" }, ...body(shown)),
  );
  target.replaceChildren(inner);
  const log = inner.querySelector(".ilog");
  if (log) log.scrollTop = log.scrollHeight; // the latest lines in view
}

/** Marks the inspector's ticket approved or sent back while the engine records it. */
export function stamp(target: HTMLElement, approved: boolean): void {
  target.querySelector(".insp-in")?.classList.add("stamped", approved ? "ok" : "no");
}
