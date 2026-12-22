// The field that adds a name to the agents' list: the same in every look but for its classes.
import { h, type VNode } from "../window/h.ts";
import { type Act, IDS, type NamesView } from "../window/view.ts";

export const nameForm = (
  { text, canAdd }: NamesView,
  act: Act,
  classes: { form?: string; input?: string; button: string },
): VNode =>
  h(
    "form",
    {
      class: classes.form,
      onsubmit: (event: Event) => {
        event.preventDefault();
        act({ do: "addName" });
      },
    },
    h("input", {
      ...{ type: "text", class: classes.input, autocomplete: "off", spellcheck: "false" },
      ...{ "data-testid": IDS.nameInput, "aria-label": "Another name", placeholder: "Add a name" },
      value: text,
      oninput: (event: Event) =>
        act({ do: "typeName", text: (event.target as HTMLInputElement).value }),
    }),
    h(
      "button",
      { type: "submit", class: classes.button, "data-testid": IDS.addName, disabled: !canAdd },
      "Add",
    ),
  );
