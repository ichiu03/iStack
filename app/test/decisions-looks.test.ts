// Every look draws a ticket's decision log and the way to it: their markup, without a browser.
import { describe, expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { type DecisionsView, IDS } from "../src/window/view.ts";

const RUNS: DecisionsView["runs"] = [
  { id: "2", label: "Run 2", note: "No decision log. The run left none.", rows: [] },
  {
    ...{ id: "1", label: "Run 1", note: null },
    rows: [
      {
        ...{ id: "0", decision: "Read <b>it</b> once", tag: "Dec 21, 9:02 AM, build" },
        facts: [
          { label: "Why", text: "Asking twice races" },
          { label: "Evidence", text: "src/a.ts:12" },
        ],
      },
    ],
  },
];

describe.each(LOOKS)("in %s", (look) => {
  const { waiting: view } = lookViews(look);
  if (!view?.ticket) throw new Error("no ticket on show");
  const { ticket } = view;

  it("the ticket has its button, or says there is none, or neither before a run ended", () => {
    const drawn = (decisions: typeof ticket.decisions) =>
      drawView({ ...view, ticket: { ...ticket, decisions } });
    const kept = drawn({ kept: true, text: "Decision log" });
    expect(kept.by(IDS.openDecisions).map(words)).toEqual(["Decision log"]);
    expect(kept.press(kept.by(IDS.openDecisions)[0])).toEqual([{ do: "openDecisions" }]);
    expect(kept.by(IDS.noDecisions)).toEqual([]);
    const none = drawn({ kept: false, text: "No decision log. The run left none." });
    expect(none.by(IDS.noDecisions).map(words)).toEqual(["No decision log. The run left none."]);
    expect(none.by(IDS.openDecisions)).toEqual([]);
    const { by } = drawn(null);
    expect([...by(IDS.openDecisions), ...by(IDS.noDecisions)]).toEqual([]);
  });

  const open = (more: Partial<DecisionsView>) => {
    const decisions = { title: "#12 decision log", waiting: null, error: null, runs: [], ...more };
    return drawView({ ...view, panel: "decisions", decisions });
  };

  it("the panel has every run's decisions, as text", () => {
    const { by, all } = open({ runs: RUNS });
    const [panel] = by(IDS.panel);
    expect([panel?.props["data-panel"], panel?.props.role]).toEqual(["decisions", "dialog"]);
    expect(words(panel ?? "")).toContain("#12 decision log");
    expect(by(IDS.panelClose)).toHaveLength(1);
    const [list] = by(IDS.decisions);
    for (const says of ["Run 2", "The run left none.", "Run 1"])
      expect(words(list ?? "")).toContain(says);
    expect(by(IDS.decision).map(words)).toEqual([
      "Read <b>it</b> onceDec 21, 9:02 AM, buildWhy: Asking twice racesEvidence: src/a.ts:12",
    ]);
    expect(all.some(({ props }) => "innerHTML" in props)).toBe(false);
  });

  it("the panel says that it is still reading, or couldn't", () => {
    for (const text of ["Loading…", "Couldn't read the decision log: gone"]) {
      const { by } = open(text === "Loading…" ? { waiting: text } : { error: text });
      expect(words(by(IDS.panel)[0] ?? "")).toContain(text);
      expect(by(IDS.decisions)).toEqual([]);
    }
  });
});
