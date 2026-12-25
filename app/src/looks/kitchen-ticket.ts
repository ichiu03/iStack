// The kitchen look's open ticket: the slip pulled down off the rail to read. Markup only.

import type { Effort } from "../../../engine/src/api.ts";
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type ActionButton,
  type DoneRow,
  IDS,
  type TicketView,
  type View,
  type WhyView,
} from "../window/view.ts";
import { askingParts, checkersPart, tastePart } from "./agent-parts.ts";
import { decisionLine } from "./decision-parts.ts";
import { adviceLine, noFoot, noteLine } from "./group-parts.ts";
import { button, choices, icon, part } from "./kitchen-parts.ts";
import { copyNotes } from "./leftover-parts.ts";
import { toDrafts } from "./problem-parts.ts";
import { askedParts, noPstackPart, PART, readingOrder } from "./review-parts.ts";
import { toRough } from "./rough-parts.ts";
import { checksBody, doneResults, seeBody } from "./see-parts.ts";

export function drawTicket({ ticket, status }: View, act: Act): VNode {
  if (!ticket) {
    // Either there are none, or the engine hasn't said yet, and then its status says so.
    return h(
      "section",
      { key: "no-ticket", class: "k-ticket k-ticket-none", "aria-label": "Open ticket" },
      h(
        "div",
        { class: "k-ticket-paper" },
        h(
          "h1",
          { "data-long": (status?.text.length ?? 0) > 110 },
          status ? status.text : "No orders yet",
        ),
        !status &&
          h("p", null, "Tell Alfred what you want in the bar below. He writes the ticket for you."),
      ),
    );
  }
  return h(
    "article",
    {
      ...{ key: ticket.id, class: "k-ticket", "aria-label": `${ticket.number} ${ticket.title}` },
      ...{ "data-testid": IDS.ticket, "data-ticket": ticket.id, "data-category": ticket.category },
    },
    h(
      "div",
      { class: "k-ticket-paper" },
      h(
        "header",
        { class: "k-ticket-head" },
        h("span", { "data-testid": IDS.where, class: "k-where" }, ticket.where),
        button(IDS.openIssue, "Open on GitHub", () => act({ do: "openIssue" }), {
          class: "k-issue",
        }),
      ),
      h(
        "div",
        { class: "k-ticket-body", tabindex: "0", role: "group", "aria-label": "Ticket" },
        drawBody(ticket, act),
      ),
      drawFoot(ticket, act),
    ),
  );
}

function drawBody(ticket: TicketView, act: Act): Child[] {
  const { title } = ticket;
  return [
    h(
      "div",
      { class: "k-title", "data-long": title.length > 60 },
      h("span", { class: "k-number" }, ticket.number),
      h("h1", { "data-testid": IDS.ticketTitle }, title),
    ),
    drawCooks(ticket),
    drawPlace(ticket),
    ...readingOrder(ticket, drawText(ticket, act), act, part),
  ];
}

function drawText(ticket: TicketView, act: Act): Child[] {
  const { goal, reasoning, done, text, because } = ticket;
  return [
    because !== null &&
      h(
        "div",
        { key: PART.because, class: ticket.calm ? "k-because k-calm" : "k-because" },
        h("p", { "data-testid": IDS.because }, because),
        ticket.hasLog && openLog(act),
      ),
    ...copyNotes(ticket, act, { note: "k-because", button: "k-soft" }),
    ...askingParts(ticket, act, "k-soft"),
    toDrafts(ticket, act, "k-soft", "k-go"),
    ...drawFinished(ticket, act),
    tastePart(ticket.taste, act, "k-soft"),
    ...toRough(ticket, act, "k-soft"),
    goal !== null && part("Goal", h("p", { "data-testid": IDS.goal, class: "k-goal" }, goal)),
    reasoning !== null && part("Reasoning", h("p", { "data-testid": IDS.reasoning }, reasoning)),
    done.length > 0 && part(PART.done, h("ul", { class: "k-done" }, done.map(drawDone))),
    noPstackPart(ticket, part),
    checkersPart(ticket, part),
    ...askedParts(ticket, part),
    text !== null && h("p", { "data-testid": IDS.text, class: "k-text" }, text),
    decisionLine(ticket, act, "k-soft"),
    drawLatest(ticket, act),
    drawModel(ticket, act),
  ];
}

/** On finished work: what was done, what it does to the tests and checks and how to see it for oneself. */
const drawFinished = ({ finished, checks, see }: TicketView, act: Act): Child[] => [
  finished && part(PART.built, h("p", { "data-testid": IDS.finished }, finished)),
  checks && part(PART.checks, checksBody(checks, act)),
  see && part(PART.see, seeBody(see)),
];

/** Who cooked it and who tasted it, written on the slip as a waiter's name would be. */
function drawCooks({ agents }: TicketView): Child {
  if (agents.length === 0) return null;
  return h(
    "p",
    { key: "cooks", class: "k-cooks" },
    agents.map(({ role, label, name, working }) =>
      h(
        "span",
        { key: role, "data-testid": IDS.ticketAgent, "data-id": role, "data-working": working },
        `${label} `,
        h("span", { class: "k-cook" }, name),
      ),
    ),
  );
}

/** Where its run is. */
const drawPlace = ({ place }: TicketView): Child =>
  place && h("p", { key: "place", class: "k-cooks", "data-testid": IDS.place }, place);

function drawDone({ id, text, check, proof, results }: DoneRow): VNode {
  const state = proof?.state ?? "none";
  return h(
    "li",
    { key: id, "data-testid": IDS.done, "data-proof": state },
    drawBox(state),
    h(
      "span",
      { class: "k-done-text" },
      h("span", null, text),
      check !== null && h("span", { class: "k-check" }, `Check: ${check}`),
    ),
    proof && h("span", { class: "k-proof" }, proof.text),
    doneResults(id, results),
  );
}

/** Ticked when proved, a cross when nothing proves it, and empty otherwise. */
function drawBox(state: string): VNode {
  const mark = { proved: "m4.5 9.3 3 3 6-6.6", unproven: "M9 4.5v5.5M9 13v.2" }[state];
  return h(
    "svg",
    { class: "k-box", viewBox: "0 0 18 18", "aria-hidden": "true" },
    h("rect", { x: "1", y: "1", width: "16", height: "16", rx: "3" }),
    mark && h("path", { d: mark }),
  );
}

const openLog = (act: Act): VNode =>
  button(IDS.openLog, "Open the log", () => act({ do: "openLog" }), { class: "k-soft" });

function drawLatest({ latest, spent }: TicketView, act: Act): Child {
  if (latest === null) return null;
  return h(
    "div",
    { key: "latest", class: "k-latest" },
    h(
      "div",
      null,
      h("p", null, h("strong", null, "Now: "), h("span", { "data-testid": IDS.latest }, latest)),
      spent && h("p", { "data-testid": IDS.spent, class: "k-spent" }, spent),
    ),
    openLog(act),
  );
}

function drawModel({ model, why, busy }: TicketView, act: Act): Child {
  if (model === null && !why) return null;
  return h(
    "div",
    { key: "model", class: "k-model" },
    model !== null && h("strong", { "data-testid": IDS.model }, model),
    why &&
      h(
        "button",
        {
          ...{ type: "button", class: "k-why", "data-testid": IDS.why },
          ...{ "aria-expanded": String(why.open), onclick: () => act({ do: "toggleWhy" }) },
        },
        "Why this model",
        icon("turn"),
      ),
    why?.open && drawWhy(why, busy, act),
  );
}

function drawWhy({ text, choices: models, efforts }: WhyView, busy: boolean, act: Act): VNode {
  const assign = (choice: string) => act({ do: "assign", choice });
  const effort = (id: string) => act({ do: "ticketEffort", effort: id as Effort });
  const row = (label: string, options: VNode) =>
    h(
      "div",
      { key: label, class: "k-why-row" },
      h("span", { class: "k-why-label" }, label),
      options,
    );
  return h(
    "div",
    { key: "why", class: "k-why-open" },
    h("p", { "data-testid": IDS.whyText }, text),
    models.length > 0 && row("Model", choices(IDS.choice, "Model", models, assign, busy)),
    efforts.length > 0 && row("Effort", choices(IDS.effort, "Effort", efforts, effort, busy)),
  );
}

function drawFoot(ticket: TicketView, act: Act): Child {
  const { note, actions, busy, category } = ticket;
  if (noFoot({ ...ticket, latest: null })) return null; // what it is at now is in its text
  return h(
    "footer",
    { class: "k-ticket-foot", "data-category": category },
    noteLine(ticket, "k-note"),
    adviceLine(ticket, "k-advice"),
    actions.map((action) => drawAction(action, busy, note !== null, act)),
  );
}

function drawAction(one: ActionButton, busy: boolean, beside: boolean, act: Act): VNode {
  const { action, label, main, key } = one;
  return h(
    "button",
    {
      ...{ key: action, type: "button", "data-testid": IDS.action, "data-action": action },
      "data-main": main || null,
      ...{ class: main && !beside ? "k-go" : "k-other", disabled: busy, "aria-keyshortcuts": key },
      onclick: () => act({ do: "ticket", action }),
    },
    label,
    key !== null && h("kbd", { "aria-hidden": "true" }, key),
  );
}
