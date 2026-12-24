// Every look draws "What you missed" and its button, from the sample views the looks are drawn with
// (test-support/look-views.ts): their markup, without a browser.
import { describe, expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { IDS, type Intent } from "../src/window/view.ts";

describe.each(LOOKS)("in %s", (look) => {
  const draw = (name: string) => {
    const view = lookViews(look)[name];
    if (!view) throw new Error(`no view ${name}`);
    return { view, ...drawView(view) };
  };

  it("the button opens it, and says when there is a new one", () => {
    const acts: Intent[] = [];
    for (const [name, isNew] of [
      ["waiting", false],
      ["reportNew", true],
    ] as const) {
      const { view, by, press } = draw(name);
      const [button] = by(IDS.openReport);
      expect(button?.props["aria-label"]).toBe(view.report.label);
      expect(button?.props["aria-expanded"]).toBe("false");
      expect(by(IDS.reportNew).map(words)).toEqual(isNew ? ["New"] : []);
      acts.push(...press(button));
    }
    const open = { do: "panel", panel: "report" };
    expect(acts).toEqual([open, open]);
    expect(draw("report").by(IDS.openReport)[0]?.props["aria-expanded"]).toBe("true");
  });

  it("the panel has all of the report, in its order, as text", () => {
    const { view, by } = draw("report");
    const report = view.report.report;
    if (!report) throw new Error("no report in it");
    const [panel] = by(IDS.panel);
    expect([panel?.props["data-panel"], panel?.props.role]).toEqual(["report", "dialog"]);
    expect(by(IDS.reportSummary).map(words)).toEqual([report.summary]);
    expect(by(IDS.reportSpent).map(words)).toEqual([report.spent]);
    expect(by(IDS.reportGroup).map((one) => one.props["data-id"])).toEqual(
      report.groups.map((one) => one.id),
    );
    const entries = report.groups.flatMap((group) => group.entries);
    const drawn = by(IDS.reportEntry).map(words);
    entries.forEach((entry, i) => {
      const { number, title, tag, what, advice, risk, todo, why, said, notes, buttons } = entry;
      const says = [
        ...[number, title, tag, what, advice?.pick, advice?.why, risk, todo, why, said, ...notes],
        ...buttons.map((one) => one.label),
      ];
      for (const one of says) if (one) expect(drawn[i]).toContain(one);
    });
    expect(drawn).toHaveLength(entries.length);
  });

  it("what a merge went by is folded away, and holds its proof and its review", () => {
    const { by, all } = draw("report");
    const folded = all.filter((node) => node.tag === "details");
    expect(folded.map((node) => node.props.open)).toEqual([undefined]);
    expect(by(IDS.reportProof)[0]?.tag).toBe("summary");
    const says = folded.map(words).join();
    for (const one of ["Proved by e2e", "Not proven", "Small and clear", "minor: A comment"]) {
      expect(says).toContain(one);
    }
  });

  it("its buttons do what the view says, and a new one is asked for only when none is on its way", () => {
    const { view, by, press } = draw("report");
    const wanted = view.report.report?.groups.flatMap((group) =>
      group.entries.flatMap((entry) => entry.buttons.map((one) => one.intent)),
    );
    expect(by(IDS.reportButton).flatMap(press)).toEqual(wanted);
    expect(press(by(IDS.makeReport)[0])).toEqual([{ do: "makeReport" }]);
    expect(press(by(IDS.panelClose)[0])).toEqual([{ do: "panel", panel: null }]);
    const waiting = draw("reportWaiting");
    expect(waiting.by(IDS.makeReport)[0]?.props.disabled).toBe(true);
    expect(waiting.by(IDS.reportWaiting).map(words)).toEqual([waiting.view.report.waiting]);
    expect(waiting.by(IDS.report)).toEqual([]);
  });

  it("without news it draws no group and no money, and what is stale or failed is said", () => {
    const nothing = draw("reportNothing");
    expect([IDS.reportGroup, IDS.reportSpent, IDS.reportStale].flatMap(nothing.by)).toEqual([]);
    const stale = draw("reportStale");
    expect(stale.by(IDS.reportStale).map(words)).toEqual([stale.view.report.report?.stale]);
    const failed = draw("reportFailed");
    expect(failed.by(IDS.reportError).map(words)).toEqual([failed.view.report.error]);
    expect(failed.by(IDS.reportError)[0]?.props.role).toBe("alert");
    expect(failed.by(IDS.report)).toHaveLength(1); // the last one is still there
  });

  it("Merge by itself is a switch like the others, with its line, above the names", () => {
    const { view, by, all } = draw("mergesHeld");
    const one = view.settings.toggles.find((toggle) => toggle.id === "auto_merge");
    const node = by(IDS.toggle).find((toggle) => toggle.props["data-id"] === "auto_merge");
    expect([node?.props.role, node?.props["aria-checked"]]).toEqual(["switch", "true"]);
    expect(node?.props["aria-label"]).toContain("Merge by itself");
    expect(all.map(words)).toContain(one?.hint);
    const names = all.findIndex((each) => each.props["data-testid"] === IDS.name);
    expect(all.indexOf(node as (typeof all)[number])).toBeLessThan(names);
  });
});
