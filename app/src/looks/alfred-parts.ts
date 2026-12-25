// What the looks share of Alfred's bar and chat, but for its classes and icons. Markup only.
import { type Child, h, type Props, type VNode } from "../window/h.ts";
import { type Act, type AlfredView, IDS, type View } from "../window/view.ts";

/** In a field of several lines: Enter sends, and Shift and Enter starts a new line. */
export const onEnter = (send: () => void) => (event: KeyboardEvent) => {
  // While the user picks from an input method's list, Enter is that list's.
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  send();
};

/** The bar's field. */
export const field = ({ bar: { text, placeholder } }: View, act: Act, more: Props): VNode =>
  h("textarea", {
    ...{ key: "input", rows: 1, autocomplete: "off", "data-testid": IDS.input },
    ...{ placeholder, value: text, ...more },
    oninput: (event: Event) =>
      act({ do: "type", text: (event.currentTarget as HTMLTextAreaElement).value }),
    onkeydown: onEnter(() => act({ do: "send" })),
  });

/** A question's choices when all can be true. They go with the words in the bar, by its Send. */
export const checklist = ({ ticks = [] }: AlfredView, act: Act): Child =>
  ticks.length > 0 &&
  h(
    "fieldset",
    { key: "ticks", class: "tick-all" },
    h("legend", null, "Tick all that apply, then press Send"),
    ticks.map(({ choice, on, recommended, disabled }) =>
      h(
        "label",
        { key: choice, class: "tick-one" },
        h("input", {
          ...{ type: "checkbox", "data-testid": IDS.tick, "data-id": choice },
          ...{ checked: on, disabled },
          onchange: () => act({ do: "tick", choice }),
          onkeydown: (event: KeyboardEvent) => {
            if (event.key === "Enter" && !event.repeat) act({ do: "send" });
          },
        }),
        h("span", null, choice, recommended && [" ", h("small", null, "Recommended")]),
      ),
    ),
  );

/** How many characters fit on a line beside the chip, in the look with the least room for them. */
const BESIDE_CHIP = 20;

/** In the bar while what is typed goes to a ticket: which one, and a button to leave it. */
export function changing({ bar }: View, act: Act, look: string, close: Child): Child {
  const { changing: number, text } = bar;
  if (!number) return null;
  const leave = `Stop changing ${number}`;
  return h(
    "span",
    {
      ...{ key: "changing", class: look, "data-testid": IDS.changing },
      "data-over": text.length > BESIDE_CHIP || text.includes("\n") ? "" : null,
    },
    h("span", null, `Changing ${number}`),
    h(
      "button",
      {
        ...{ type: "button", "data-testid": IDS.leaveChange, "aria-label": leave, title: leave },
        onclick: () => act({ do: "leaveChange" }),
      },
      close,
    ),
  );
}

/** What he says of the tickets he filed: each one's number in it is a button to that ticket. */
export const withTickets = (text: string, numbers: number[], act: Act): Child[] =>
  text.split(/(#\d+)/).map((part, i) => {
    const number = Number(part.slice(1));
    if (!numbers.includes(number) || !part.startsWith("#")) return part;
    return h(
      "button",
      {
        ...{ key: `${i}`, type: "button", class: "to-ticket", "data-testid": IDS.filedTicket },
        ...{ "data-id": number, "aria-label": `Show ${part}` },
        onclick: () => act({ do: "showFiled", number }),
      },
      part,
    );
  });

/** By the bar once the chat has closed on new tickets: which they are. */
export const filedNews = ({ bar: { filed } }: View, act: Act, look: string): Child =>
  !!filed &&
  h(
    "p",
    { key: "filed", class: look, role: "status", "data-testid": IDS.alfredStatus },
    withTickets(filed.text, filed.numbers, act),
  );
