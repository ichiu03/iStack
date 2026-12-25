// Arcade: a pixel-game street where every ticket is a robot. It waits at the gate for the user, works
// in the factory, stands in the castle to be tried, and ends as a coin in the vault. The board below
// holds the one the user picked. Its panels are in arcade-panels.ts.

import type { Category, Effort } from "../../../engine/src/api.ts";
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type ActionButton,
  type Card,
  type DoneRow,
  type Group,
  IDS,
  type LookModule,
  type TicketView,
  type View,
  type WhyView,
} from "../window/view.ts";
import { askingParts, checkersPart, tastePart } from "./agent-parts.ts";
import { alfredFace, box, icon, type Mark, mark, robot } from "./arcade-art.ts";
import { bar, howChecked, options, panel, press, section } from "./arcade-panels.ts";
import { autopilotPill } from "./autopilot-parts.ts";
import { callCard } from "./call-parts.ts";
import { decisionLine } from "./decision-parts.ts";
import { adviceLine, groupBox, groupHeading, noteLine, parts } from "./group-parts.ts";
import { copyNotes } from "./leftover-parts.ts";
import { toDrafts } from "./problem-parts.ts";
import { repoName } from "./repo-name.ts";
import { askedParts, noPstackPart, PART, readingOrder } from "./review-parts.ts";
import { toRough } from "./rough-parts.ts";
import { checksBody, doneResults, seeBody } from "./see-parts.ts";

export const arcade: LookModule = {
  id: "arcade",
  render(view: View, act: Act): VNode {
    return h(
      "div",
      { class: "arc", "data-look": "arcade", "data-testid": IDS.window },
      h("div", { class: "arc-sky", "aria-hidden": "true" }),
      h("div", { class: "arc-wall", "aria-hidden": "true" }),
      h(
        "header",
        { class: "arc-top" },
        h("h1", null, "iStack"),
        repoName(view, act, "arc-repo", icon("away")),
        autopilotPill(view, act),
      ),
      street(view, act),
      alerts(view, act),
      h(
        "main",
        { class: "arc-stage" },
        h("div", { class: "arc-post arc-post-left", "aria-hidden": "true" }),
        view.ticket ? board(view.ticket, view.panel, act) : nothing(view),
        h("div", { class: "arc-post arc-post-right", "aria-hidden": "true" }),
        view.panel && ON_BOARD.has(view.panel)
          ? panel(view, act)
          : callCard(view.call, act, "arc-button arc-small"),
      ),
      view.panel && !ON_BOARD.has(view.panel) ? panel(view, act) : null,
      bar(view, act),
    );
  },
};

/** Panels that take the board's place; the others stand on the bar. */
const ON_BOARD = new Set<View["panel"]>(["results", "log", "decisions", "report"]);

function alerts({ status, notice }: View, act: Act): VNode | null {
  if (!status && !notice) return null;
  return h(
    "div",
    { class: "arc-alerts" },
    status &&
      h(
        "p",
        {
          class: "arc-alert",
          role: "status",
          "data-testid": IDS.status,
          "data-state": status.state,
        },
        status.text,
      ),
    notice &&
      h(
        "div",
        {
          class: `arc-alert arc-alert-${notice.tone}`,
          role: notice.tone === "error" ? "alert" : "status",
          "data-testid": IDS.notice,
        },
        h("span", null, notice.text),
        notice.action &&
          h(
            "button",
            {
              ...press(act, { do: "notice" }),
              class: "arc-button arc-small",
              "data-testid": IDS.noticeAction,
            },
            notice.action,
          ),
        notice.other &&
          h(
            "button",
            {
              ...press(act, { do: "notice", other: true }),
              class: "arc-button arc-small",
              "data-testid": IDS.noticeOther,
            },
            notice.other,
          ),
      ),
  );
}

/** Nobody can say yet who is where: there is no ticket, and the engine's status says why. */
const unknown = ({ status, ticket }: View): boolean => status !== null && ticket === null;

const NOBODY: Record<Category, string> = {
  needs_yes: "All caught up",
  working: "Nobody at work",
  ready: "None here now",
  shipped: "Nothing shipped yet",
};

function street(view: View, act: Act): VNode {
  const lit = view.panel === "results" ? "shipped" : view.ticket?.category;
  return h(
    "div",
    { class: "arc-street" },
    parts(view.groups, (group) => [
      group.category === "working" && h("div", { class: "arc-crate", "aria-hidden": "true" }),
      building(group, group.category === lit, view, act),
    ]),
  );
}

function building(group: Group, lit: boolean, view: View, act: Act): VNode {
  const shipped = group.category === "shipped";
  return groupBox(
    group,
    { class: `arc-building arc-${group.category}` },
    groupHeading(
      group,
      lit ? "arc-sign arc-lit" : "arc-sign",
      act,
      group.label,
      h("span", { class: "arc-count", "data-testid": IDS.groupCount }, group.count),
    ),
    shipped ? shelves(group, view, act) : crowd(group, view, act),
    shipped && resultsButton(view.panel === "results", act),
  );
}

function crowd({ category, cards, elsewhere }: Group, view: View, act: Act): VNode | null {
  if (!cards.length) {
    const away = elsewhere && `${elsewhere} finished, waiting for you under Needs you`;
    const name = away ? "arc-nobody arc-away" : "arc-nobody";
    return unknown(view) ? null : h("p", { class: name }, away || NOBODY[category]);
  }
  return h(
    "ul",
    { class: "arc-crowd" },
    cards.map((card) =>
      h(
        "li",
        { key: card.id, class: "arc-spot" },
        h(
          "button",
          cardProps(card, act, "arc-card"),
          card.selected && mark("arrow"),
          card.tag ? bubble(card, card.tag) : sign(category, card),
          robot(card.number),
          card.agent &&
            h("span", { class: "arc-name arc-worn", "data-testid": IDS.cardAgent }, card.agent),
          h("span", { class: "arc-plate" }, words(card)),
        ),
      ),
    ),
  );
}

/** What stands over a robot with no words of its own to say. */
function sign(category: Category, card: Card): VNode | null {
  const name: Mark | null =
    card.tone === "problem"
      ? "stopped"
      : card.tone === "live"
        ? "live"
        : category === "needs_yes"
          ? "bang"
          : null;
  return name && !card.selected ? mark(name) : null;
}

const bubble = (card: Card, tag: string): VNode =>
  h("span", { class: `arc-bubble arc-tone-${card.tone}` }, tag);

const cardProps = (card: Card, act: Act, className: string) => ({
  ...press(act, { do: "select", ticket: card.id }),
  class: className,
  title: `${card.number} ${card.title}\n${card.line}${card.agent ? `\n${card.agent} is on it` : ""}`,
  "data-testid": IDS.card,
  "data-ticket": card.id,
  "aria-current": card.selected ? "true" : null,
});

const words = (card: Card): VNode[] => [
  h(
    "span",
    { class: "arc-card-title" },
    h("b", { class: "arc-number" }, card.number),
    ` ${card.title}`,
  ),
  h(
    "span",
    { class: "arc-card-line" },
    card.place && h("b", { class: "arc-place", "data-testid": IDS.cardPlace }, card.place),
    card.line,
  ),
];

const SHELVES = 3;

function shelves({ category, cards, count }: Group, view: View, act: Act): VNode {
  const spare = Math.max(0, SHELVES - cards.length);
  return h(
    "ul",
    { class: "arc-shelves" },
    cards.map((card) =>
      h(
        "li",
        { key: card.id, class: "arc-shelf" },
        h(
          "button",
          cardProps(card, act, "arc-prize"),
          h("span", { class: "arc-coin", "aria-hidden": "true" }),
          h("span", { class: "arc-prize-words" }, words(card), card.tag && bubble(card, card.tag)),
        ),
      ),
    ),
    Array.from({ length: spare }, (_, i) =>
      h(
        "li",
        {
          key: `spare-${i}`,
          class: count > cards.length ? "arc-shelf arc-coins" : "arc-shelf",
          "aria-hidden": count ? "true" : null,
        },
        !count && i === 0 && !unknown(view) && h("span", { class: "arc-bare" }, NOBODY[category]),
      ),
    ),
  );
}

const resultsButton = (open: boolean, act: Act): VNode =>
  h(
    "button",
    {
      ...press(act, { do: "panel", panel: "results" }),
      class: "arc-results-button",
      "data-testid": IDS.openResults,
      "aria-expanded": String(open),
    },
    open ? "Close results" : "See results",
  );

/** The board without a ticket: there are none, or the engine's status says why none shows. */
const nothing = ({ status }: View): VNode =>
  h(
    "div",
    { class: "arc-board arc-nothing" },
    alfredFace("arc-portrait"),
    h(
      "div",
      null,
      h("p", { class: titleSize(status?.text ?? "") }, status ? status.text : "No tickets yet"),
      !status && [
        h("p", null, "Tell Alfred what you want in the bar below. He writes the ticket with you,"),
        h("p", null, "and no work starts until you say yes."),
      ],
    ),
  );

function board(ticket: TicketView, open: View["panel"], act: Act): VNode {
  return h(
    "article",
    {
      key: ticket.id,
      class: "arc-board",
      "aria-label": ticket.title,
      "data-testid": IDS.ticket,
      "data-ticket": ticket.id,
      "data-category": ticket.category,
      inert: ON_BOARD.has(open), // it is behind that panel
    },
    h(
      "header",
      { class: "arc-head" },
      heading(ticket, act),
      !ticket.review && controls(ticket, act),
    ),
    !ticket.review && adviceLine(ticket, "arc-advice"),
    h(
      "div",
      { class: "arc-body", tabindex: "0", role: "group", "aria-label": "Ticket text" },
      ...readingOrder(ticket, text(ticket, act), act, (name, body) =>
        section(name, "arc-risky", body),
      ),
    ),
    // Read first, then pressed.
    ticket.review &&
      h("footer", { class: "arc-yes" }, adviceLine(ticket, "arc-advice"), controls(ticket, act)),
  );
}

/** On finished work: what was done, and what it does to the tests and checks. */
const finishedParts = ({ finished, checks }: TicketView, act: Act): Child[] => [
  finished &&
    h(
      "div",
      { key: PART.built, class: "arc-because arc-finished" },
      h("h3", null, PART.built),
      h("p", { "data-testid": IDS.finished }, finished),
    ),
  checks &&
    h(
      "div",
      { key: PART.checks, class: "arc-because arc-checks" },
      h("h3", null, PART.checks),
      checksBody(checks, act),
    ),
];

/** All that is said of it under its title. */
const text = (ticket: TicketView, act: Act): Child[] => [
  ...finishedParts(ticket, act),
  ticket.because &&
    h(
      "div",
      { key: PART.because, class: ticket.calm ? "arc-because arc-calm" : "arc-because" },
      !ticket.calm && mark("bang"),
      h("p", { "data-testid": IDS.because }, ticket.because),
      ticket.hasLog && fullLog(act),
    ),
  ...copyNotes(ticket, act, { note: "arc-because", button: "arc-button arc-small" }),
  ...askingParts(ticket, act, "arc-button arc-small"),
  tastePart(ticket.taste, act, "arc-button arc-small"),
  toDrafts(ticket, act, "arc-button arc-small", "arc-button arc-main"),
  ...toRough(ticket, act, "arc-button arc-small"),
  ticket.see && section(PART.see, "arc-see", seeBody(ticket.see)),
  ticket.text && h("p", { class: "arc-text", "data-testid": IDS.text }, ticket.text),
  ...sections(ticket),
  noPstackPart(ticket, (title, body) => section(title, "arc-tests", body)),
  checkersPart(ticket, (title, body) => section(title, "arc-tests", body)),
  ...askedParts(ticket, (title, body) => section(title, "arc-tests", body)),
  decisionLine(ticket, act, "arc-button arc-small"),
  ticket.model || ticket.why ? footer(ticket, act) : null,
];

/** Long titles are set smaller, so they stay whole. The longest are long ones too. */
function titleSize({ length }: string): string {
  if (length > 110) return "arc-title arc-title-long arc-title-longest";
  return length > 45 ? "arc-title arc-title-long" : "arc-title";
}

function heading(ticket: TicketView, act: Act): VNode {
  return h(
    "div",
    { class: "arc-heading" },
    h(
      "div",
      { class: "arc-eyebrow" },
      h("span", { class: "arc-where", "data-testid": IDS.where }, ticket.where),
      h("span", null, `Ticket ${ticket.number}`),
      h(
        "button",
        {
          ...press(act, { do: "openIssue" }),
          class: "arc-link",
          "data-testid": IDS.openIssue,
        },
        "Open on GitHub",
        icon("away"),
      ),
      ticket.agents.map(({ role, label, name, working }) =>
        h(
          "span",
          { key: role, class: "arc-credit", "data-testid": IDS.ticketAgent, "data-id": role },
          `${label} `,
          h("b", { class: working ? "arc-name arc-busy" : "arc-name" }, name),
        ),
      ),
      ticket.place && h("span", { key: "place", "data-testid": IDS.place }, ticket.place),
    ),
    h("h2", { class: titleSize(ticket.title), "data-testid": IDS.ticketTitle }, ticket.title),
  );
}

const fullLog = (act: Act): VNode =>
  h(
    "button",
    {
      ...press(act, { do: "openLog" }),
      class: "arc-button arc-small",
      "data-testid": IDS.openLog,
    },
    "Full log",
  );

function controls(ticket: TicketView, act: Act): VNode {
  return h(
    "div",
    { class: "arc-controls" },
    ticket.latest !== null &&
      h(
        "div",
        { class: "arc-now" },
        h(
          "div",
          null,
          h("p", { "data-testid": IDS.latest, title: ticket.latest }, `Now: ${ticket.latest}`),
          ticket.spent && h("p", { class: "arc-spent", "data-testid": IDS.spent }, ticket.spent),
        ),
        fullLog(act),
      ),
    noteLine(ticket, "arc-note"),
    ticket.actions.length > 0 &&
      h(
        "div",
        { class: "arc-actions" },
        // The ticket's first button stands last, on the right. The one that stands out keeps its place.
        [...ticket.actions].reverse().map((button) => action(button, ticket.busy, act)),
      ),
  );
}

const action = (button: ActionButton, busy: boolean, act: Act): VNode =>
  h(
    "button",
    {
      ...press(act, { do: "ticket", action: button.action }),
      key: button.action,
      class: button.main && button.action !== "undo" ? "arc-button arc-main" : "arc-button",
      disabled: busy,
      "data-testid": IDS.action,
      "data-action": button.action,
      "data-main": button.main || null,
      "aria-keyshortcuts": button.key,
    },
    button.label,
    button.key && h("kbd", { class: "arc-key", "aria-hidden": "true" }, button.key),
  );

/** Side by side; before a yes, what proves it stands by itself, as it is read before the others. */
function sections({ goal, reasoning, done, review }: TicketView): VNode[] {
  const what = done.length > 0 && section(PART.done, "arc-done", h("ul", null, done.map(doneRow)));
  const why = [
    goal && section("Goal", "arc-goal", h("p", { "data-testid": IDS.goal }, goal)),
    reasoning &&
      section("Reasoning", "arc-reasoning", h("p", { "data-testid": IDS.reasoning }, reasoning)),
  ];
  const rows: [string, Child[]][] = review
    ? [
        [PART.done, [what]],
        ["why", why],
      ]
    : [["all", [...why, what]]];
  return rows
    .filter(([, row]) => row.some(Boolean))
    .map(([key, row]) => h("div", { key, class: "arc-sections" }, row));
}

function doneRow({ id, text, check, proof, results }: DoneRow): VNode {
  const state = proof?.state ?? "none";
  const checked = howChecked(check);
  return h(
    "li",
    { key: id, class: "arc-item", "data-testid": IDS.done, "data-proof": state },
    box(state),
    h(
      "div",
      null,
      h("p", null, text, !proof && checked),
      proof && h("p", { class: `arc-proof arc-proof-${state}` }, proof.text, checked),
      doneResults(id, results),
    ),
  );
}

function footer({ model, why, busy }: TicketView, act: Act): VNode {
  return h(
    "footer",
    { class: "arc-foot" },
    model && h("strong", { class: "arc-model", "data-testid": IDS.model }, model),
    why &&
      h(
        "button",
        {
          ...press(act, { do: "toggleWhy" }),
          class: "arc-button arc-why",
          "data-testid": IDS.why,
          "aria-expanded": String(why.open),
        },
        "Why this model",
        icon("chevron"),
      ),
    why?.open && whyMore(why, busy, act),
  );
}

const whyMore = ({ text, choices, efforts }: WhyView, busy: boolean, act: Act): VNode[] => [
  h("p", { key: "text", class: "arc-why-text", "data-testid": IDS.whyText }, text),
  h(
    "div",
    { key: "change", class: "arc-change" },
    options("Model", IDS.choice, choices, busy, (choice) => act({ do: "assign", choice })),
    options("Effort", IDS.effort, efforts, busy, (id) =>
      act({ do: "ticketEffort", effort: id as Effort }),
    ),
  ),
];
