// The drafts Alfred made of what agents reported, in the card that shows what the calls saved
// (call-parts.ts), and the button on a ticket's page that leads there: the same in every look, which
// colour them in their CSS (the `reported-` classes). An agent's words are children here, so only text.
import { type Child, h, type Props, type VNode } from "../window/h.ts";
import {
  type Act,
  type CallView,
  IDS,
  type ReportedView,
  type TicketView,
} from "../window/view.ts";

/** On a ticket's page, in what the look says it stopped for; `look` is the button's class. */
export const toDrafts = ({ reported, number }: TicketView, act: Act, look: string): Child =>
  !!reported &&
  h(
    "button",
    {
      ...{ key: "drafts", type: "button", class: look, "data-testid": IDS.openDrafts },
      onclick: () => act({ do: "showDrafts", number: Number(number.slice(1)) }),
    },
    reported,
  );

export const reportedList = ({ reported, already }: CallView, act: Act, look: string): Child =>
  reported.length > 0 &&
  h(
    "section",
    { key: "reported", class: "reported-all" },
    h("h3", null, "Reported by your agents"),
    reported.map((one) => drawReported(one, act, look)),
    already.map((one) =>
      h("p", { key: one, class: "call-note", "data-testid": IDS.reportedAlready }, one),
    ),
  );

const drawReported = (one: ReportedView, act: Act, look: string): VNode =>
  h(
    "article",
    { key: one.id, class: "reported", "data-testid": IDS.reported, "data-id": one.id },
    h(
      "button",
      {
        ...{ key: "fold", type: "button", class: "reported-fold", "data-id": one.id },
        ...{ "data-testid": IDS.reportedFold, "aria-expanded": String(one.open) },
        onclick: () => act({ do: "openDraft", id: one.id }),
      },
      h("b", null, one.title),
      h("span", { class: "call-note" }, one.kind),
    ),
    one.note !== null &&
      h(
        "p",
        { key: "note", class: "reported-note", role: "status", "data-testid": IDS.reportedNote },
        one.note,
      ),
    one.open && inside(one, act, look),
    // Said even while it is folded: it is why nothing came of a press.
    one.problem !== null &&
      h(
        "p",
        {
          key: "problem",
          class: "call-problem",
          role: "alert",
          "data-testid": IDS.reportedProblem,
        },
        one.problem,
      ),
  );

const inside = (one: ReportedView, act: Act, look: string): Child[] => [
  one.typing ? fields(one, one.typing, act) : written(one),
  one.said.map(({ who, text }, i) =>
    h(
      "blockquote",
      { key: `said ${i}`, class: "reported-said", "data-testid": IDS.reportedSaid },
      h("p", { class: "call-note" }, who),
      h("p", { class: "reported-text" }, text),
    ),
  ),
  h("div", { key: "buttons", class: "reported-buttons" }, buttons(one, act, look)),
];

/** What a yes would file: what changed, what iStack reads off it, then every word of it. */
const written = ({ what, facts, body }: ReportedView): Child[] => [
  what !== null && h("p", { key: "what", "data-testid": IDS.reportedWhat }, what),
  facts.length > 0 &&
    h(
      "ul",
      { key: "facts", class: "reported-facts", "data-testid": IDS.reportedFacts },
      facts.map((one) => h("li", { key: one }, one)),
    ),
  body !== null &&
    h(
      "p",
      { key: "body", class: "reported-text reported-body", "data-testid": IDS.reportedBody },
      body,
    ),
];

function fields({ id, busy }: ReportedView, typing: { title: string; body: string }, act: Act) {
  const field = (name: "title" | "body", tag: string, label: string, more: Props): VNode =>
    h(tag, {
      ...{ key: name, class: "call-field", "data-id": id, "aria-label": label, ...more },
      ...{ value: typing[name], readonly: busy, autocomplete: "off" },
      oninput: ({ currentTarget }: Event) =>
        act({
          ...{ do: "typeDraft", id, field: name },
          text: (currentTarget as HTMLInputElement).value,
        }),
    });
  return h(
    "div",
    { key: "fields", class: "reported-fields" },
    field("title", "input", "The ticket's title", { "data-testid": IDS.reportedTitle }),
    field("body", "textarea", "The ticket's text", { rows: 8, "data-testid": IDS.reportedText }),
  );
}

const buttons = ({ id, busy, title, from, ...one }: ReportedView, act: Act, look: string) => [
  one.buttons.map(({ action, label, main }) =>
    h(
      "button",
      {
        ...{ key: action, type: "button", class: main ? `${look} reported-main` : look },
        ...{ "data-testid": IDS.reportedAction, "data-id": id, "data-action": action },
        ...{ "aria-label": `${label}: ${title}`, disabled: busy },
        onclick: () => act({ do: "draft", id, action }),
      },
      label,
    ),
  ),
  from.ticket !== null &&
    h(
      "button",
      {
        ...{ key: "from", type: "button", class: look, "data-id": id },
        "data-testid": IDS.reportedFrom,
        onclick: () => act({ do: "select", ticket: from.ticket as string }),
      },
      `Show ticket ${from.number}`,
    ),
];
