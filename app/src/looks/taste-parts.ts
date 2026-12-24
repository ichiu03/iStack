// The questions of taste on a finished ticket: what its agent asked, the answer that stands, and a button
// for each of the others. The same markup in every look, which styles it by its classes. Markup only.
import { type Child, h, type VNode } from "../window/h.ts";
import { type Act, IDS, type TasteOption, type TasteSection } from "../window/view.ts";

interface Drawn {
  act: Act;
  /** The look's class for a button that isn't the main one. */
  button: string;
  canPick: boolean;
}

const optionOf = ({ id, label, on, mark }: TasteOption, { act, button, canPick }: Drawn): VNode =>
  h(
    "li",
    { key: id, class: "taste-answer" },
    mark !== null
      ? h(
          "p",
          { class: "taste-kept", "data-testid": on ? IDS.tasteNow : IDS.tasteNext, "data-id": id },
          h("b", null, label),
          h("span", { class: "taste-mark" }, mark),
        )
      : h(
          "button",
          {
            ...{
              type: "button",
              class: `${button} taste-other`,
              "data-testid": IDS.tastePick,
              "data-id": id,
            },
            ...{ disabled: !canPick, onclick: () => act({ do: "pickTaste", option: id }) },
          },
          label,
        ),
  );

/** The questions' part of a ticket; `button` is the look's class for a button that isn't the main one. */
export const tastePart = (
  taste: TasteSection | null | undefined,
  act: Act,
  button: string,
): Child =>
  taste &&
  h(
    "section",
    { key: "taste", class: "taste", "data-testid": IDS.taste, "aria-label": taste.label },
    h("h3", null, taste.label),
    taste.says !== null &&
      h("p", { key: "says", class: "taste-says", "data-testid": IDS.tasteSays }, taste.says),
    taste.questions.map(({ id, question, options, note }) =>
      h(
        "div",
        { key: id, class: "taste-one", "data-testid": IDS.tasteQuestion, "data-id": id },
        h("h4", null, question),
        h(
          "ul",
          { class: "taste-answers", "aria-label": question },
          options.map((option) => optionOf(option, { act, button, canPick: taste.canPick })),
        ),
        note !== null && h("p", { class: "taste-note", "data-testid": IDS.tasteNote }, note),
      ),
    ),
  );
