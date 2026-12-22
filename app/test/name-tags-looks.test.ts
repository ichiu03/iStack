// Every look draws agents' names and the list of them, from the sample views the looks are drawn
// with (test-support/look-views.ts): their markup, without a browser.
import { describe, expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { looks } from "../src/looks/index.ts";
import type { VNode } from "../src/window/h.ts";
import { IDS, type Intent } from "../src/window/view.ts";

const text = (node: VNode | string): string =>
  typeof node === "string" ? node : node.children.map(text).join("");
const inside = (node: VNode): VNode[] => [
  node,
  ...node.children.flatMap((child) => (typeof child === "string" ? [] : inside(child))),
];

describe.each(LOOKS)("in %s", (look) => {
  const acts: Intent[] = [];
  const drawn = (name: string) => {
    const view = lookViews(look)[name];
    if (!view) throw new Error(`no view ${name}`);
    const all = inside(looks[look].render(view, (intent) => void acts.push(intent)));
    const by = (id: string) => all.filter((node) => node.props["data-testid"] === id);
    /** Where in the page the first with this test id is. */
    const place = (id: string) => all.findIndex((node) => node.props["data-testid"] === id);
    return { view, by, place };
  };

  it("who is at work is on the ticket's card, and nobody on the others", () => {
    const { view, by } = drawn("full");
    const cards = view.groups.flatMap((group) => group.cards);
    const named = cards.filter((card) => card.agent !== null).length;
    expect(named).toBeGreaterThan(1);
    expect(named).toBeLessThan(cards.length);
    const tags = by(IDS.card).map((card) =>
      inside(card).find((node) => node.props["data-testid"] === IDS.cardAgent),
    );
    expect(tags.map((tag) => (tag ? text(tag) : null)).sort()).toEqual(
      cards.map((card) => card.agent).sort(),
    );
  });

  it("who built it and who reviewed it are on the ticket's page", () => {
    const agents = drawn("ready").by(IDS.ticketAgent);
    expect(agents.map((node) => [node.props["data-id"], text(node)])).toEqual([
      ["builder", "Built by Bob"],
      ["reviewer", "Reviewed by Lucy"],
    ]);
  });

  it("the settings list the names, each with its own remove button, and say what is wrong", () => {
    const { view, by } = drawn("names");
    const { list, text: typed, error } = view.settings.names;
    expect(by(IDS.name).map((node) => node.props["data-id"])).toEqual(list);
    expect(by(IDS.name).map(text)).toEqual(list);
    const labels = by(IDS.removeName).map((node) => node.props["aria-label"]);
    expect(labels).toEqual(list.map((name) => `Remove ${name}`));
    expect(by(IDS.nameInput)[0]?.props.value).toBe(typed);
    expect(by(IDS.namesError).map(text)).toEqual([error]);
    acts.length = 0;
    for (const node of [by(IDS.removeName)[1], by(IDS.startingNames)[0]]) {
      (node?.props as { onclick(): void } | undefined)?.onclick();
    }
    expect(acts).toEqual([{ do: "removeName", name: list[1] }, { do: "startingNames" }]);
  });

  it("a setting that didn't save says so above them all, and the growing list is last", () => {
    const { by, place } = drawn("settingsFailed");
    expect(by(IDS.settingsError).map(text)).toEqual(["Couldn't save: the engine did not answer"]);
    const order = [IDS.settingsError, IDS.look, IDS.toggle, IDS.defaultEffort, IDS.sync, IDS.name];
    const places = order.map(place);
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
  });
});
