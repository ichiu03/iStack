// The rough versions Alfred makes, in the card that shows what the calls saved (call-parts.ts), and the
// buttons on a ticket's page that open those it names: the same in every look.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type MadeView, type TicketView } from "../window/view.ts";

const open = (id: string, act: Act) => () => act({ do: "rough", id, action: "open" });

/** On a ticket's page; `look` is the class of its buttons. */
export const toRough = ({ rough = [] }: TicketView, act: Act, look: string): Child[] =>
  rough.map(({ id, label }) =>
    h(
      "button",
      {
        ...{ key: id, type: "button", class: `${look} to-rough`, onclick: open(id, act) },
        ...{ "data-testid": IDS.openRough, "data-id": id },
      },
      label,
    ),
  );

export const madeList = (made: MadeView[], act: Act, look: string): Child =>
  made.length > 0 &&
  h(
    "section",
    { key: "made", class: "reported-all" },
    h("h3", null, "Made to settle a question"),
    made.map((one) => drawMade(one, act, look)),
  );

const drawMade = (one: MadeView, act: Act, look: string): VNode =>
  h(
    "article",
    { key: one.id, class: "reported", "data-testid": IDS.made, "data-id": one.id },
    h("b", null, one.title),
    h("p", { class: "call-note", role: "status", "data-testid": IDS.madeKind }, one.kind),
    one.note !== null && h("p", { key: "note", "data-testid": IDS.madeNote }, one.note),
    one.says !== null &&
      h("p", { key: "says", class: "reported-text", "data-testid": IDS.madeSays }, one.says),
    h("div", { key: "buttons", class: "reported-buttons" }, buttons(one, act, look)),
    one.problem !== null &&
      h(
        "p",
        { key: "problem", class: "call-problem", role: "alert", "data-testid": IDS.madeProblem },
        one.problem,
      ),
  );

const buttons = ({ id, title, busy, ...one }: MadeView, act: Act, look: string) =>
  one.buttons.map(({ action, label, main }) => {
    const onclick = () => act({ do: "rough", id, action });
    const shows = { "data-testid": IDS.madeAction, "data-id": id, "data-action": action };
    const looks = { class: main ? `${look} reported-main` : look, disabled: busy };
    const said = { "aria-label": `${label}: ${title}` };
    return h(
      "button",
      { key: action, type: "button", ...looks, ...shows, ...said, onclick },
      label,
    );
  });
