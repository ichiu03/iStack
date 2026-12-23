// What the looks share of Alfred's bar and chat, but for its classes and icons. Markup only.
import { type Child, h } from "../window/h.ts";
import { type Act, IDS, type View } from "../window/view.ts";

/** In the bar while what is typed goes to a ticket: which one, and a button to leave it. */
export function changing({ bar }: View, act: Act, look: string, close: Child): Child {
  const { changing: number } = bar;
  if (!number) return null;
  const leave = `Stop changing ${number}`;
  return h(
    "span",
    { key: "changing", class: look, "data-testid": IDS.changing },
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
