// The box for today's own daily limit, beside the limit's switch in the settings: what it says, what it saves,
// and that every look draws it with its label, its words and what went wrong.
import { describe, expect, it, vi } from "vitest";
import { type Board, type DailyLimitSetting, LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { looks } from "../src/looks/index.ts";
import { limitPart, limitView } from "../src/window/core-limit.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import type { VNode } from "../src/window/h.ts";
import { type Act, IDS } from "../src/window/view.ts";

const LIMIT: DailyLimitSetting = {
  ...{ daily_limit: "on", limit_usd: 200, today_usd: 12.5, cost: "plan" },
};
const OWN = { limit_usd: 300, usual_usd: 200 };

const having = (over: Partial<DailyLimitSetting> = {}, more: Partial<State> = {}): State => ({
  ...{ ...firstState(), ...more },
  board: { daily_limit: { ...LIMIT, ...over } } as unknown as Board,
});

describe("today's own limit in the settings", () => {
  it("is left out until the board says what it is, and holds today's amount then", () => {
    expect(limitView(firstState())).toBeNull();
    expect(limitView(having(OWN))).toMatchObject({ text: "300", canSave: false, error: null });
    expect(limitView(having(OWN, { limitText: "400" }))).toMatchObject({ canSave: true });
    expect(limitView(having(OWN, { limitText: "400", saving: true }))?.canSave).toBe(false);
  });

  it.each<[string, Partial<DailyLimitSetting>, string, string | null]>([
    [
      "the usual one",
      {},
      "Today it is $200.00, as usual. Another amount counts for today only.",
      null,
    ],
    ["one of its own", OWN, "Today it is $300.00. From tomorrow it is $200.00 again.", "$200.00"],
    [
      "a lower one than is spent",
      { limit_usd: 10, usual_usd: 200 },
      "Today it is $10.00. It is reached, so work waits. From tomorrow it is $200.00 again.",
      "$200.00",
    ],
    [
      "a lower one while the limit is off",
      { limit_usd: 10, usual_usd: 200, daily_limit: "off" },
      "Today it is $10.00. From tomorrow it is $200.00 again.",
      "$200.00",
    ],
  ])("says what today goes by, and what it goes back to: %s", (_which, over, hint, usual) => {
    expect(limitView(having(over))).toMatchObject({ hint, back: usual && `Back to ${usual}` });
  });

  it("says that an amount that isn't saved doesn't count, and what does", () => {
    const hint = (limitText: string, over = {}) => limitView(having(over, { limitText }))?.hint;
    expect(hint("50")).toBe(
      "Today it is $200.00, as usual. The amount in the box isn't saved yet. Another amount counts for today only.",
    );
    expect(hint("50", OWN)).toBe(
      "Today it is $300.00. The amount in the box isn't saved yet. From tomorrow it is $200.00 again.",
    );
    expect(hint("200 ")).toBe(limitView(having())?.hint);
  });

  /** What the box does in `state`, with the engine saving each; `meanwhile` runs while it does. */
  function box(state: State, meanwhile = () => {}) {
    const save = vi.fn(async (_: string | null, keep: () => void) => {
      meanwhile();
      keep();
    });
    const to = vi.fn();
    const later = vi.fn(() => to);
    return { save, later, to, part: limitPart({ state, changed() {}, later, save }) };
  }

  it("saves what is typed, keeps what is typed meanwhile, and stays in the box", async () => {
    const state = having({}, { limitError: "No" });
    const { save, later, to, part } = box(state);
    part.typeLimit({ do: "typeLimit", text: "300" });
    expect(state.limitError).toBeNull();
    await part.saveLimit();
    expect(save.mock.calls.map(([today]) => today)).toEqual(["300"]);
    expect(state.limitText).toBeNull();
    expect(to).toHaveBeenLastCalledWith(`[data-testid="${IDS.limitInput}"]`);
    // It asks as it begins, so that it can tell whether the user has turned to something else since.
    expect(later.mock.invocationCallOrder[0]).toBeLessThan(save.mock.invocationCallOrder[0] ?? 0);
    await part.saveLimit(); // it is today's already
    expect(save).toHaveBeenCalledTimes(1);

    const other = having({}, { limitText: "300" });
    const slow = box(other, () => Object.assign(other, { limitText: "350" }));
    await slow.part.saveLimit();
    expect(other.limitText).toBe("350");
  });

  it("goes back to the usual one, whatever was typed", async () => {
    const state = having(OWN, { limitText: "9" });
    const { save, part } = box(state);
    await part.usualLimit();
    expect(save.mock.calls.map(([today]) => today)).toEqual([null]);
    expect(state.limitText).toBeNull();
  });
});

describe.each(LOOKS)("the settings in %s", (look) => {
  const all = (node: VNode): VNode[] => [
    node,
    ...node.children.flatMap((child) => (typeof child === "string" ? [] : all(child))),
  ];
  const words = (node: VNode | undefined): string =>
    node?.children.map((child) => (typeof child === "string" ? child : words(child))).join("") ??
    "";

  it("have the box right after the switch, with its label, its words, its error and the way back", () => {
    const { settings: view } = lookViews(look);
    if (!view) throw new Error("no view of the settings");
    const typed = { limitText: "x", limitError: "Couldn't save: no", saving: true };
    const limit = limitView(having(OWN, typed));
    const toggle = { id: "daily_limit", label: "Daily money limit", hint: null };
    const toggles = [{ ...toggle, on: true, disabled: false }, ...view.settings.toggles];
    const act = vi.fn<Act>();
    const page = looks[look].render(
      { ...view, settings: { ...view.settings, limit, toggles } },
      act,
    );
    const nodes = all(page);
    const found = (id: string) => nodes.filter(({ props }) => props["data-testid"] === id);
    const at = (id: string) => nodes.findIndex(({ props }) => props["data-testid"] === id);
    const [, second] = found(IDS.toggle);
    expect(found(IDS.limit)).toHaveLength(1);
    expect(at(IDS.toggle)).toBeLessThan(at(IDS.limit));
    expect(at(IDS.limit)).toBeLessThan(nodes.indexOf(second as VNode));

    const [input] = found(IDS.limitInput);
    expect(input?.props).toMatchObject({ "aria-label": "Today’s limit, in dollars", value: "x" });
    expect(words(found(IDS.limitHint)[0])).toBe(limit?.hint);
    expect(found(IDS.limitHint)[0]?.props.role).toBe("status");
    expect(found(IDS.limitError)[0]?.props.role).toBe("alert");
    expect(words(found(IDS.limitError)[0])).toBe("Couldn't save: no");
    const [back] = found(IDS.usualLimit) as [VNode];
    expect(words(back)).toBe("Back to $200.00");
    expect(back.props.disabled).toBe(true); // while another setting is being saved
    (back.props.onclick as () => void)();
    const form = nodes.find(({ children }) => children[0] === input) as VNode;
    (form.props.onsubmit as (event: object) => void)({ preventDefault() {} });
    expect(act.mock.calls).toEqual([[{ do: "usualLimit" }], [{ do: "saveLimit" }]]);
  });
});
