// What each of Claude's roles runs on, for the user to change: the same in every look but for its classes.
import { h, type VNode } from "../window/h.ts";
import { type Act, IDS, type ModelsView, type Option } from "../window/view.ts";

export interface ModelClasses {
  section: string;
  hint: string;
  row: string;
  note: string;
}

const pick = (
  { id, label, disabled }: { id: string; label: string; disabled: boolean },
  options: Option[],
  chosen: (id: string) => void,
): VNode =>
  h(
    "select",
    {
      ...{ "data-testid": id, "aria-label": label, disabled },
      value: options.find((one) => one.on)?.id,
      onchange: (event: Event) => chosen((event.target as HTMLSelectElement).value),
    },
    options.map((one) => h("option", { key: one.id, value: one.id }, one.label)),
  );

const row = (role: ModelsView["rows"][number], act: Act, classes: ModelClasses): VNode => {
  const { id, label, hint, note, models, efforts, disabled } = role;
  const model = { id: IDS.roleModel, label: `${label}: model`, disabled };
  const effort = { id: IDS.roleEffort, label: `${label}: effort`, disabled };
  return h(
    "div",
    { key: id, class: classes.row, "data-testid": IDS.role, "data-id": id },
    h("b", null, label),
    pick(model, models, (to) => act({ do: "roleModel", role: id, model: to })),
    pick(effort, efforts, (to) => {
      const known = (["low", "medium", "high"] as const).find((one) => one === to);
      if (known) act({ do: "roleEffort", role: id, effort: known });
    }),
    h("p", { class: classes.hint }, hint),
    note !== null && h("p", { class: classes.note, "data-testid": IDS.roleNote }, note),
  );
};

export const modelRows = (
  view: ModelsView | null | undefined,
  act: Act,
  classes: ModelClasses,
): VNode | null | undefined =>
  view &&
  h(
    "section",
    { key: "models", class: classes.section, "aria-label": "Models and effort" },
    h("h3", null, "Models and effort"),
    h("p", { class: classes.hint }, view.hint),
    view.rows.map((one) => row(one, act, classes)),
  );
