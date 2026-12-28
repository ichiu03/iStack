// The settings' one-line fields with a button: the name that is added to the agents' list, today's daily limit
// and the outside reviewer's login. The same in every look but for their classes.
import { type Child, h, type VNode } from "../window/h.ts";
import {
  type Act,
  type FieldView,
  IDS,
  type Intent,
  type LimitView,
  type NamesView,
  type OutsiderView,
} from "../window/view.ts";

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
  /** Another button after it. */
  more?: Child;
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
    field.more,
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

interface FieldClasses extends Classes {
  section: string;
  hint: string;
  error: string;
}

interface Section {
  key: string;
  title: string;
  view: FieldView;
  field: Omit<Field, "text" | "can" | "says">;
  /** The test ids of all of it, its hint and its error. */
  ids: { all: string; hint: string; error: string };
}

/** A setting of one line: what it is, what it means, its field, and why the last change wasn't made. */
const fieldSection = (
  { key, title, view, field, ids }: Section,
  act: Act,
  classes: FieldClasses,
): VNode =>
  h(
    "section",
    { key, class: classes.section, "aria-label": title, "data-testid": ids.all },
    h("p", null, h("b", null, title)),
    // It changes once another one is saved, which VoiceOver then says.
    h("p", { class: classes.hint, role: "status", "data-testid": ids.hint }, view.hint),
    fieldForm({ ...field, text: view.text, can: view.canSave, says: "Save" }, act, classes),
    view.error !== null &&
      h("p", { class: classes.error, role: "alert", "data-testid": ids.error }, view.error),
  );

/** The outside reviewer: who it is, and what that means; nothing until the engine has said. */
export const outsider = (
  view: OutsiderView | null | undefined,
  act: Act,
  classes: FieldClasses,
): VNode | null =>
  view
    ? fieldSection(
        {
          ...{ key: "outsider", title: "Outside reviewer", view },
          ids: { all: IDS.outsider, hint: IDS.outsiderHint, error: IDS.outsiderError },
          field: {
            ...{ label: "The outside reviewer’s login on GitHub", placeholder: "Nobody" },
            ...{ input: IDS.outsiderInput, button: IDS.saveOutsider },
            ...{ type: (text) => ({ do: "typeOutsider", text }), done: { do: "saveOutsider" } },
          },
        },
        act,
        classes,
      )
    : null;

/** Under the switch `id`, when that is the daily limit's: what the limit is for today alone. */
export const todaysLimit = (
  id: string,
  view: LimitView | null | undefined,
  act: Act,
  classes: FieldClasses,
): VNode | null =>
  view && id === "daily_limit"
    ? fieldSection(
        {
          ...{ key: "limit", title: "Today’s limit, in dollars", view },
          ids: { all: IDS.limit, hint: IDS.limitHint, error: IDS.limitError },
          field: {
            ...{ label: "Today’s limit, in dollars", placeholder: "300" },
            ...{ input: IDS.limitInput, button: IDS.saveLimit },
            ...{ type: (text) => ({ do: "typeLimit", text }), done: { do: "saveLimit" } },
            more:
              view.back !== null &&
              h(
                "button",
                {
                  ...{ type: "button", class: classes.button, "data-testid": IDS.usualLimit },
                  ...{ disabled: view.busy, onclick: () => act({ do: "usualLimit" }) },
                },
                view.back,
              ),
          },
        },
        act,
        classes,
      )
    : null;
