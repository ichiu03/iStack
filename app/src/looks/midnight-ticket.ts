// Midnight's ticket: what is written on the dial.

import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type ActionButton,
  type DoneRow,
  IDS,
  type TicketView,
  type WhyView,
} from "../window/view.ts";
import { askingParts, checkersPart, tastePart } from "./agent-parts.ts";
import { decisionLine } from "./decision-parts.ts";
import { adviceLine, noFoot, noteLine } from "./group-parts.ts";
import { copyNotes } from "./leftover-parts.ts";
import { type Icon, icon } from "./midnight-art.ts";
import { button, part, segments } from "./midnight-parts.ts";
import { toDrafts } from "./problem-parts.ts";
import { askedParts, noPstackPart, PART, readingOrder } from "./review-parts.ts";
import { toRough } from "./rough-parts.ts";
import { checksBody, doneResults, seeBody } from "./see-parts.ts";

/** Longer than this and the title is set smaller, so it stays at two or three lines. */
const LONG_TITLE = 56;

const MARK: Record<string, Icon> = { proved: "tick", unproven: "gap", loading: "spin" };

const doneRow = ({ id, text, check, proof, results }: DoneRow): VNode => {
  const state = proof?.state ?? "none";
  return h(
    "li",
    { key: id, "data-testid": IDS.done, "data-proof": state },
    icon(MARK[state] ?? "ring"),
    h(
      "div",
      { class: "item pair" },
      h(
        "div",
        null,
        h("p", null, text),
        check && h("p", { class: "check" }, check),
        doneResults(id, results),
      ),
      proof && h("p", { class: "proof" }, proof.text),
    ),
  );
};

const written = (label: string, id: string, text: string | null): Child =>
  text !== null && part(label, h("p", { "data-testid": id, class: "prose" }, text));

const whyOpen = (why: WhyView, act: Act): VNode =>
  h(
    "div",
    { class: "why-open" },
    h("p", { "data-testid": IDS.whyText }, why.text),
    why.choices.length > 0 &&
      segments(IDS.choice, "Model", why.choices, (choice) => act({ do: "assign", choice })),
    why.efforts.length > 0 &&
      segments(IDS.effort, "Effort", why.efforts, (id) => {
        const effort = (["low", "medium", "high"] as const).find((one) => one === id);
        if (effort) act({ do: "ticketEffort", effort });
      }),
  );

const model = ({ model: name, why }: TicketView, act: Act): Child =>
  (name !== null || why !== null) &&
  part(
    "Model",
    h(
      "div",
      { class: "model" },
      name === null
        ? h("p", { class: "quiet" }, "Not chosen yet")
        : h("p", { "data-testid": IDS.model }, name),
      why &&
        button(
          IDS.why,
          "why",
          () => act({ do: "toggleWhy" }),
          { "aria-expanded": String(why.open) },
          "Why this model",
          icon(why.open ? "shut" : "open"),
        ),
    ),
    why?.open && whyOpen(why, act),
  );

const action = (one: ActionButton, ticket: TicketView, act: Act): VNode =>
  button(
    IDS.action,
    one.main && one.action !== "undo" ? "go" : "soft",
    () => act({ do: "ticket", action: one.action }),
    {
      ...{ key: one.action, "data-action": one.action, disabled: ticket.busy },
      ...{ "aria-keyshortcuts": one.key, "data-main": one.main || null },
    },
    one.label,
    one.key && h("kbd", { "aria-hidden": "true" }, one.key),
  );

const fullLog = (act: Act): VNode =>
  button(IDS.openLog, "soft small", () => act({ do: "openLog" }), { key: "log" }, "Full log");

/** Under the text and never scrolled away: what is happening, and what to press. */
const foot = (ticket: TicketView, act: Act): Child => {
  const { latest, spent, actions } = ticket;
  if (noFoot(ticket)) return null;
  return h(
    "footer",
    { class: "foot" },
    latest !== null && [
      h(
        "p",
        { key: "latest", class: "now", title: latest },
        icon("spin"),
        h("span", { "data-testid": IDS.latest }, latest),
      ),
      spent && h("p", { key: "spent", "data-testid": IDS.spent, class: "spent" }, spent),
      fullLog(act),
    ],
    noteLine(ticket, "now said", icon("tick")),
    adviceLine(ticket, "advice"),
    actions.map((one) => action(one, ticket, act)),
  );
};

const top = (ticket: TicketView, act: Act): Child[] => [
  h(
    "div",
    { class: "meta" },
    h("p", { "data-testid": IDS.where, class: "where" }, ticket.where),
    button(
      IDS.openIssue,
      "issue",
      () => act({ do: "openIssue" }),
      { "aria-label": `Ticket ${ticket.number}, open on GitHub` },
      `Ticket ${ticket.number}`,
      icon("away"),
    ),
    ticket.agents.map(({ role, label, name, working }) =>
      h(
        "p",
        { key: role, "data-testid": IDS.ticketAgent, "data-id": role },
        `${label} `,
        h("span", { class: working ? "agent at-work" : "agent" }, name),
      ),
    ),
    ticket.place && h("p", { key: "place", "data-testid": IDS.place }, ticket.place),
  ),
  h(
    "h2",
    {
      "data-testid": IDS.ticketTitle,
      class: ticket.title.length > LONG_TITLE ? "title long" : "title",
    },
    ticket.title,
  ),
  ticket.because !== null &&
    h(
      "div",
      { class: ticket.calm ? "because calm" : "because" },
      !ticket.calm && icon("stop"),
      h("p", { "data-testid": IDS.because }, ticket.because),
      ticket.hasLog && fullLog(act),
    ),
];

/** `away`: a page lies over it, so it keeps its place and its scroll but can't be seen or used. */
export const ticketPage = (ticket: TicketView, away: boolean, act: Act): VNode =>
  h(
    "article",
    {
      ...{ key: ticket.id, class: away ? "ticket away" : "ticket", "data-testid": IDS.ticket },
      ...{ "data-ticket": ticket.id, "data-category": ticket.category },
    },
    h(
      "div",
      { class: "scroll" },
      ...top(ticket, act),
      ...readingOrder(
        ticket,
        [
          ...copyNotes(ticket, act, { note: "because", button: "soft small" }),
          toDrafts(ticket, act, "soft small", "go"),
          ...askingParts(ticket, act, "soft small"),
          written(PART.built, IDS.finished, ticket.finished ?? null),
          ticket.checks && part(PART.checks, checksBody(ticket.checks, act)),
          ticket.see && part(PART.see, seeBody(ticket.see)),
          tastePart(ticket.taste, act, "soft small"),
          ...toRough(ticket, act, "soft small"),
          ticket.goal !== null &&
            part("Goal", h("p", { "data-testid": IDS.goal, class: "goal" }, ticket.goal)),
          written("Reasoning", IDS.reasoning, ticket.reasoning),
          ticket.done.length > 0 &&
            part(PART.done, h("ul", { class: "done" }, ticket.done.map(doneRow))),
          noPstackPart(ticket, part),
          checkersPart(ticket, part),
          ...askedParts(ticket, part),
          written("Ticket", IDS.text, ticket.text),
          decisionLine(ticket, act, "soft small"),
          model(ticket, act),
        ],
        act,
        part,
      ),
    ),
    foot(ticket, act),
  );
