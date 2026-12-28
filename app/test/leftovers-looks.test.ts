// Every look draws the question about a copy and the list of old leftovers, from the sample views
// (test-support/look-views.ts): what they say, and what each button asks for.
import { describe, expect, it } from "vitest";
import { LOOKS } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { IDS, type View } from "../src/window/view.ts";

describe.each(LOOKS)("in %s", (look) => {
  const sample = (name: string) => lookViews(look)[name] as View;

  it("a ticket asks what becomes of its copy, with where that is and the two choices", () => {
    const view = sample("unsaved");
    const { by, press } = drawView(view);
    const [first, second, saved] = view.ticket?.copies ?? [];
    expect(by(IDS.copy).map(words)).toEqual([
      `${first?.text}${first?.path}Keep itDelete it`,
      `${second?.text}${second?.path}`,
      `${saved?.text}Keep itDelete it`,
    ]);
    expect(by(IDS.copyChoice).flatMap(press)).toEqual([
      { do: "copy", attempt: 1, choice: "keep" },
      { do: "copy", attempt: 1, choice: "delete" },
      { do: "copy", attempt: null, choice: "keep" },
      { do: "copy", attempt: null, choice: "delete" },
    ]);
    expect(by(IDS.notDeleted).map(words)).toEqual([view.ticket?.notDeleted]);
    expect(drawView(sample("waiting")).by(IDS.copy)).toEqual([]);
    expect(drawView(sample("waiting")).by(IDS.notDeleted)).toEqual([]);
  });

  it("while the answer is on its way, the choices are off", () => {
    const view = sample("unsaved");
    if (view.ticket) view.ticket = { ...view.ticket, busy: true };
    const off = drawView(view)
      .by(IDS.copyChoice)
      .map(({ props }) => props.disabled);
    expect(off).toEqual([true, true, true, true]);
  });

  it("the settings offer to clean up, and list nothing before that", () => {
    const { all, by, press } = drawView(sample("settings"));
    expect(by(IDS.findLeftovers).map(words)).toEqual(["Clean up old leftovers"]);
    const part = all.find(({ props }) => props["aria-label"] === "Old leftovers");
    expect(part && words(part)).toContain(
      "Files you put by hand in a folder that a build makes again",
    );
    expect(press(by(IDS.findLeftovers)[0])).toEqual([{ do: "findLeftovers" }]);
    expect([...by(IDS.leftover), ...by(IDS.cleanLeftovers), ...by(IDS.simulators)]).toEqual([]);
  });

  it("the list has each one's size and place, a tick only where it isn't clean, and the total", () => {
    const view = sample("leftovers");
    const { items, summary, said, error, cleanLabel, simulators } = view.settings.leftovers;
    const { by, press } = drawView(view);
    expect(by(IDS.leftoversSaid).map(words)).toEqual([`${said} ${summary}`]);
    expect(by(IDS.leftoversError).map(words)).toEqual([error]);
    expect(by(IDS.leftover).map(words)).toEqual(
      items.map(({ text, path, size, note }) => `${text}${path}${size}${note ?? ""}`),
    );
    const ticks = by(IDS.leftoverTick).map(({ props }) => [props["data-id"], props.checked]);
    expect(ticks).toEqual([
      ["unticked", false],
      ["ticked", true],
    ]);
    expect(by(IDS.cleanLeftovers).map(words)).toEqual([cleanLabel]);
    expect(press(by(IDS.cleanLeftovers)[0])).toEqual([{ do: "cleanLeftovers" }]);
    expect(by(IDS.simulators).map(words).join("")).toContain(simulators[0]);
  });
});
