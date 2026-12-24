// A question whose answers can all be true, in the window: what it shows, what is kept while the user
// ticks, and what is sent. Against a fake Alfred, then as each look's markup, without a browser.
import { beforeEach, describe, expect, it, test, vi } from "vitest";
import { type AlfredState, LOOKS } from "../../engine/src/api.ts";
import { draft, FakeAlfred, type Reply } from "../../test-support/alfred-bridge-fake.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { looks } from "../src/looks/index.ts";
import { type AlfredPart, alfredPart } from "../src/window/alfred.ts";
import type { VNode } from "../src/window/h.ts";
import { IDS, type Intent } from "../src/window/view.ts";

const WHERE: Reply = {
  ...{ ask: "Where should search work?", choices: ["In a list", "Across lists", "In the archive"] },
  ...{ kind: "tick_all", recommended: ["Across lists"] },
};
const SEARCH: Reply = { drafts: [draft("Search")] };

let fake: FakeAlfred;
let part: AlfredPart;
let shown: ReturnType<AlfredPart["view"]>;
let unsent = "";

const draw = () => {
  shown = part.view();
};
/** A window on this Alfred, as the core opens one. */
function open() {
  const keepUnsent = (text: string) => {
    unsent = text;
  };
  const host = { showPanel: vi.fn(), filed: vi.fn(), changed: draw, keepUnsent };
  part = alfredPart({ bridge: fake, ...host });
  draw();
}
/** Presses in one go, then lets whatever they started settle. */
async function press(...intents: Intent[]) {
  expect(intents.map((intent) => part.handle(intent))).not.toContain(false);
  await new Promise((done) => setTimeout(done, 0));
}
const tick = (choice: string): Intent => ({ do: "tick", choice });
const type = (text: string): Intent => ({ do: "type", text });
const SEND: Intent = { do: "send" };
async function step() {
  await fake.step();
  await part.poll();
}
const ticked = () => shown.alfred.ticks?.filter(({ on }) => on).map(({ choice }) => choice);
const answers = () => fake.sent("alfredSend").slice(1);
const about = () => ({ request: fake.state.request, question: fake.state.question?.id });

/** He has asked `first`, and says `then` after the answers. */
async function asked(first: Reply = WHERE, ...then: Reply[]) {
  fake.replies = [first, ...then];
  await press(type("Make search work"), SEND);
  await step();
  expect(shown.alfred.phase).toBe("asking");
}

beforeEach(() => {
  fake = new FakeAlfred();
  open();
});

test("it shows as boxes, his recommendation marked and nothing ticked, with no buttons", async () => {
  await asked();
  expect(shown.alfred.choices).toEqual([]);
  expect(shown.alfred.ticks).toEqual([
    { choice: "In a list", on: false, recommended: false, disabled: false },
    { choice: "Across lists", on: false, recommended: true, disabled: false },
    { choice: "In the archive", on: false, recommended: false, disabled: false },
  ]);
  expect(shown.bar).toMatchObject({
    canSend: false,
    placeholder: "Add anything in your own words",
  });
});

test("ticks and the words beside them go as one answer, in the question's order", async () => {
  await asked(WHERE, SEARCH);
  const answer = { ...about(), text: "and fast", ticked: ["In a list", "In the archive"] };
  await press(tick("In the archive"), tick("Across lists"), tick("In a list"));
  await press(tick("Across lists"), tick("Not offered"), type(" and fast "));
  expect(ticked()).toEqual(["In a list", "In the archive"]);
  await press(SEND, SEND); // a double press
  expect(answers()).toEqual([answer]);
  expect(shown.bar.text).toBe("");
  expect(shown.alfred).toMatchObject({ phase: "thinking", ticks: [] });
  expect(shown.alfred.messages.at(-1)?.text).toBe("✓ In a list\n✓ In the archive\nand fast");
});

test("ticks alone can be sent, and words with none ticked", async () => {
  await asked(WHERE, WHERE);
  await press(tick("Across lists"));
  expect(shown.bar.canSend).toBe(true);
  const [first] = [about(), await press(SEND)];
  await step();
  expect(ticked()).toEqual([]); // the next question starts with none
  const second = about();
  await press(SEND); // nothing to send
  await press(type("Nowhere yet"), SEND);
  expect(answers()).toEqual([
    { ...first, text: "", ticked: ["Across lists"] },
    { ...second, text: "Nowhere yet", ticked: [] },
  ]);
});

test("what is ticked stays as he is read again, and once a send has failed", async () => {
  await asked(WHERE, SEARCH);
  await press(tick("In a list"), type("and fast"));
  fake.state = structuredClone(fake.state);
  await part.poll();
  draw();
  expect(ticked()).toEqual(["In a list"]);
  vi.spyOn(fake, "alfredSend").mockRejectedValueOnce(new Error("fetch failed"));
  await press(SEND);
  expect(shown.alfred.error).toContain("may not have arrived");
  expect(ticked()).toEqual(["In a list"]);
  expect(shown.bar.text).toBe("and fast");
  await press(SEND);
  expect(answers()).toMatchObject([{ text: "and fast", ticked: ["In a list"] }]);
  expect(shown.alfred).toMatchObject({ phase: "thinking", error: null });
});

test("ticks he had before the answer was lost aren't sent again", async () => {
  await asked(WHERE, SEARCH);
  await press(tick("In a list"));
  const real = fake.alfredSend.bind(fake);
  vi.spyOn(fake, "alfredSend").mockImplementationOnce(async (body) => {
    await real(body);
    throw new Error("fetch failed");
  });
  await press(SEND);
  await part.poll();
  draw();
  expect(shown.alfred).toMatchObject({ phase: "thinking", error: null, ticks: [] });
  await step();
  expect(answers()).toHaveLength(1);
});

test("ticks changed after an answer was lost aren't taken for the ones he has", async () => {
  await asked(WHERE, SEARCH);
  await press(tick("In a list"));
  const heard = fake.alfredSend.bind(fake);
  const lost = new Error("fetch failed"); // he has it, but his answer never comes
  vi.spyOn(fake, "alfredSend").mockImplementationOnce((said) =>
    heard(said).then(() => Promise.reject(lost)),
  );
  await press(SEND);
  expect(shown.alfred.error).toContain("may not have arrived");
  await press(tick("Across lists"), SEND);
  expect(shown.alfred.error).toContain("wasn't sent");
  expect(fake.state.messages.at(-1)?.ticked).toEqual(["In a list"]);
});

test("Enter on a box with nothing to send leaves the focus there", async () => {
  await asked();
  const focus = vi.fn();
  vi.stubGlobal("document", { querySelector: () => ({ focus, closest: () => null }) });
  try {
    await press(SEND);
    expect(focus).not.toHaveBeenCalled();
    await press(tick("In a list"), SEND);
    expect(focus).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an answer to a question that has changed is refused, the new one shown with nothing ticked", async () => {
  await asked();
  await press(tick("Across lists"), type("and fast"));
  const question = { ...(fake.state.question as NonNullable<AlfredState["question"]>), id: "q9" };
  fake.state = { ...fake.state, question };
  await press(SEND);
  expect(shown.alfred).toMatchObject({
    phase: "asking",
    error: "Alfred has moved on to another question. Your message wasn't sent.",
  });
  expect(ticked()).toEqual([]);
  expect(shown.bar.text).toBe("and fast");
});

test("Cancel gives the typed words back, never the ticks", async () => {
  await asked();
  await press(tick("Across lists"), SEND);
  expect(answers()).toMatchObject([{ ticked: ["Across lists"] }]);
  await press({ do: "cancelAlfred" });
  expect(shown.bar.text).toBe("Make search work");
});

test("words kept over a restart still know what was ticked with them", async () => {
  await asked(WHERE, SEARCH);
  await press(tick("In a list"), type("and fast"));
  const sent = { ...fake.state.messages[0], text: "and fast", ticked: ["In a list"] };
  vi.spyOn(fake, "alfredSend").mockImplementationOnce(() => new Promise(() => {}));
  await press(SEND);
  const before = unsent;
  const messages = [...fake.state.messages, sent] as AlfredState["messages"];
  fake.state = { ...fake.state, phase: "thinking", question: null, messages };
  open();
  part.restore(before);
  await part.poll();
  draw();
  expect(shown.bar.text).toBe(""); // he has them
});

test("a question that takes one choice, or doesn't say, keeps its buttons", async () => {
  for (const kind of ["pick_one", undefined] as const) {
    fake = new FakeAlfred();
    open();
    await asked({ ask: "Which?", choices: ["One", "Other"], ...(kind && { kind }) });
    expect(shown.alfred).toMatchObject({ choices: ["One", "Other"], ticks: [] });
    const answer = { ...about(), text: "Other" };
    await press({ do: "answer", choice: "Other" });
    expect(answers()).toEqual([answer]);
  }
});

describe.each(LOOKS)("in %s", (look) => {
  const inside = (node: VNode): VNode[] => [
    node,
    ...node.children.flatMap((child) => (typeof child === "string" ? [] : inside(child))),
  ];
  const text = (node: VNode | string): string =>
    typeof node === "string" ? node : node.children.map(text).join("");

  it("each choice is a checkbox in its label, in a named group; a change ticks and Enter sends", () => {
    const view = lookViews(look).askingMany;
    if (!view) throw new Error("no view");
    const acts: Intent[] = [];
    const all = inside(looks[look].render(view, (intent) => void acts.push(intent)));
    const [group] = all.filter((node) => node.tag === "fieldset");
    if (!group) throw new Error("no group");
    expect(text(inside(group).find((node) => node.tag === "legend") as VNode)).toMatch(/^Tick all/);
    const labels = inside(group).filter((node) => node.tag === "label");
    expect(labels.map(text).map((said) => said.endsWith(" Recommended"))).toEqual([
      true,
      true,
      false,
    ]);
    const boxes = labels.map((label) => inside(label).find((node) => node.tag === "input"));
    expect(boxes.map((box) => [box?.props.type, box?.props.checked])).toEqual([
      ["checkbox", true],
      ["checkbox", false],
      ["checkbox", false],
    ]);
    const box = boxes[1]?.props as { onchange(): void; onkeydown(event: object): void };
    box.onchange();
    for (const key of [" ", "Enter"]) box.onkeydown({ key, repeat: false });
    expect(acts).toEqual([tick("Across lists"), SEND]);
    expect(boxes[1]?.props["data-testid"]).toBe(IDS.tick);
  });
});
