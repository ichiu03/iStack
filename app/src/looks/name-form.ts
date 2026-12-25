// The settings' one-line fields with a button: the name that is added to the agents' list, and the outside
// reviewer's login. The same in every look but for their classes.
import { h, type VNode } from "../window/h.ts";
import { type Act, IDS, type Intent, type NamesView, type OutsiderView } from "../window/view.ts";

interface Classes {
  form?: string;
  input?: string;
  button: string;
}

interface Field {
  text: string;
  /** What the field is called, and what stands in it while it is empty. */
  label: string;
  placeholder: string;
  input: string;
  button: string;
  says: string;
  can: boolean;
  type: (text: string) => Intent;
  done: Intent;
}

const fieldForm = (field: Field, act: Act, classes: Classes): VNode =>
  h(
    "form",
    {
      class: classes.form,
      onsubmit: (event: Event) => {
        event.preventDefault();
        act(field.done);
      },
    },
    h("input", {
      ...{ type: "text", class: classes.input, autocomplete: "off", spellcheck: "false" },
      ...{ "data-testid": field.input, "aria-label": field.label, placeholder: field.placeholder },
      value: field.text,
      oninput: (event: Event) => act(field.type((event.target as HTMLInputElement).value)),
    }),
    h(
      "button",
      {
        ...{ type: "submit", class: classes.button, "data-testid": field.button },
        disabled: !field.can,
      },
      field.says,
    ),
  );

export const nameForm = ({ text, canAdd }: NamesView, act: Act, classes: Classes): VNode =>
  fieldForm(
    {
      ...{ text, label: "Another name", placeholder: "Add a name", can: canAdd, says: "Add" },
      ...{ input: IDS.nameInput, button: IDS.addName, done: { do: "addName" } },
      type: (typed) => ({ do: "typeName", text: typed }),
    },
    act,
    classes,
  );

/** How another repo is added, which only the user does, by hand. */
export const moreRepos = (hint: string): VNode =>
  h(
    "p",
    { key: "more-repos", class: hint, "data-testid": IDS.moreRepos },
    "To add another repo, write ",
    h("b", { class: "unbroken" }, "repo.<owner>/<name>=on"),
    ", with its name as on GitHub, on a line of its own in ~/.istack/settings.",
  );

/** The outside reviewer: who it is, and what that means; nothing until the engine has said. */
export const outsider = (
  view: OutsiderView | null | undefined,
  act: Act,
  classes: Classes & { section: string; hint: string; error: string },
): VNode | null =>
  view
    ? h(
        "section",
        {
          ...{ key: "outsider", class: classes.section },
          ...{ "aria-label": "Outside reviewer", "data-testid": IDS.outsider },
        },
        h("p", null, h("b", null, "Outside reviewer")),
        h("p", { class: classes.hint, "data-testid": IDS.outsiderHint }, view.hint),
        fieldForm(
          {
            ...{ text: view.text, can: view.canSave, says: "Save", placeholder: "Nobody" },
            ...{ label: "The outside reviewer’s login on GitHub", done: { do: "saveOutsider" } },
            ...{ input: IDS.outsiderInput, button: IDS.saveOutsider },
            type: (text) => ({ do: "typeOutsider", text }),
          },
          act,
          classes,
        ),
        view.error !== null &&
          h(
            "p",
            { class: classes.error, role: "alert", "data-testid": IDS.outsiderError },
            view.error,
          ),
      )
    : null;
