// A labelled box with one button, for the user to say something to an agent. The same markup in every look,
// which styles it by its classes. Markup only.
import { h, type VNode } from "../window/h.ts";

export interface SayBox {
  label: string;
  hint?: string;
  button: string;
  most: number;
  /** The test ids of the box and its button. */
  ids: [text: string, send: string];
  typed(text: string): void;
  send(): void;
}

/** `look` is the look's class for a button that isn't the main one. */
export const sayBox = (
  { text, busy, canSend }: { text: string; busy: boolean; canSend: boolean },
  { label, hint, button, most, ids, typed, send }: SayBox,
  look: string,
): VNode =>
  h(
    "form",
    {
      ...{ key: "form", class: "plan-form" },
      onsubmit: (event: Event) => {
        event.preventDefault();
        send();
      },
    },
    h(
      "label",
      null,
      h("span", null, label),
      h("textarea", {
        ...{ rows: 2, class: "plan-text", "data-testid": ids[0], maxlength: most, value: text },
        ...{ placeholder: hint ?? "", disabled: busy },
        oninput: (event: Event) => typed((event.currentTarget as HTMLTextAreaElement).value),
      }),
    ),
    h("button", { type: "submit", class: look, "data-testid": ids[1], disabled: !canSend }, button),
  );
