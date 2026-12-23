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
