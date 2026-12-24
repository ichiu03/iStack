// Talking to Alfred in the window: what is typed is never lost, a ticket is changed only while the
// user can see that it is, and the next step is at hand.
import { afterEach, describe, expect, test, vi } from "vitest";
import { draft, type Reply } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, idOf, openWith, wait } from "../../test-support/core-window.ts";
import { IDS, type Intent } from "../src/window/view.ts";

vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);
afterEach(closeCore);

const ASKS = "Tell Alfred what you want";

/** The user's yes to each draft on show, one press each, the last of which files them. */
async function yesToEach(w: Window): Promise<void> {
  for (const _ of w.view().alfred.drafts) {
    await wait(1_000); // the next one can be read first
    await w.press({ do: "file" });
  }
}

describe("a question about a ticket sent back", () => {
  /** #10 is sent back, and Alfred asks what to change in it. */
  async function sentBack() {
    const w = await coreWindow(10, 11);
    await w.does("sendBack");
    expect(w.view().bar).toMatchObject({
      changing: "#10",
      placeholder: "What should change?",
    });
    return w;
  }

  test.each([
    ["Escape", (w: Window) => w.key("Escape")],
    ["the chat's close button", (w: Window) => w.press({ do: "panel", panel: null })],
    ["another ticket", (w: Window) => w.select(11)],
    ["the chip's x", (w: Window) => w.press({ do: "leaveChange" })],
  ])("ends with %s, so what is typed next is a new request", async (_, leave) => {
    const w = await sentBack();
    await w.press({ do: "type", text: "add a dark" });
    expect(w.view().bar.changing).toBe("#10"); // after typening starts too
    await leave(w);
    expect(w.view().panel).toBeNull();
    expect(w.view().bar).toMatchObject({ changing: null, placeholder: ASKS, text: "add a dark" });
    await w.say("add a dark theme");
    expect(w.engine.sent("alfredSend")).toEqual([{ text: "add a dark theme" }]);
    expect(w.engine.sent("alfredRevise")).toEqual([]);
  });

  test("ends without losing what was half typed before it, or what was typed since", async () => {
    const w = await coreWindow(10, 11);
    await w.press({ do: "type", text: "Before." });
    await w.does("sendBack");
    await w.press({ do: "type", text: "Since." });
    await w.select(11);
    expect(w.view().bar.text).toBe("Before. Since.");
    expect(w.view().ticket?.id).toBe(idOf(11));
  });

  test("stays while another panel covers the chat, and while its answer is on its way", async () => {
    const w = await sentBack();
    await w.press({ do: "panel", panel: "settings" });
    await w.key("Escape");
    expect([w.view().panel, w.view().bar.changing]).toEqual(["alfred", "#10"]);
    w.engine.replies = [{ drafts: [draft("Smaller", { number: 10 })] }];
    await w.press({ do: "type", text: "Smaller" }, { do: "send" }, { do: "panel", panel: null });
    expect(w.engine.sent("alfredRevise")).toHaveLength(1);
    await w.step();
    expect(w.view().alfred.fileLabel).toBe("Update #10");
    expect(w.view().bar.changing).toBe("#10"); // the chat is closed, but words still go to it
  });

  test("has a hint that fits beside the chip, whatever Alfred is at", async () => {
    const w = await sentBack();
    const hints = [w.view().bar.placeholder];
    const next = async (reply?: Reply) => {
      if (reply) w.engine.replies = [reply];
      await (reply ? w.step() : w.say("Smaller"));
      expect(w.view().bar).toMatchObject({ changing: "#10", text: "" });
      hints.push(w.view().bar.placeholder);
    };
    await next();
    await next({ ask: "Which?", choices: ["In a list"] });
    await w.press({ do: "answer", choice: "In a list" });
    await next({ fail: "No network." });
    await next();
    await next({ ask: "How small?" });
    await w.select(11);
    await w.does("sendBack"); // it is next
    hints.push(w.view().bar.placeholder);
    await next();
    await next({ drafts: [draft("Smaller", { number: 10 })] });
    expect(hints).toEqual([
      ...["What should change?", "Anything else?", "Or type an answer", "Try again, or cancel"],
      ...["Anything else?", "Type your answer", "Answer this first", "Anything else?"],
      "Say what to change",
    ]);
  });

  test("Cancel with an old chat behind it closes the chat", async () => {
    const w = await coreWindow(10);
    await w.say("Something");
    await w.press({ do: "cancelAlfred" });
    await w.does("sendBack");
    await w.press({ do: "cancelAlfred" });
    expect(w.view().panel).toBeNull();
  });
});

type Window = Awaited<ReturnType<typeof coreWindow>>;

/** Cancel, and the chip's x. */
const LEAVES = ["cancelAlfred", "leaveChange"] as const;

/** #10 was sent back, and the change Alfred was at, "Smaller", is left with `leave`. */
async function leftChange(leave: (typeof LEAVES)[number]) {
  const w = await coreWindow(10);
  await w.does("sendBack");
  await w.say("Smaller");
  await w.press({ do: leave });
  await wait(1_000);
  return w;
}

describe("Send back undone before anything was said", () => {
  test.each([
    ["Cancel", (w: Window) => w.press({ do: "cancelAlfred" })],
    ["the chip's x", (w: Window) => w.press({ do: "leaveChange" })],
    ["the chat's close button", (w: Window) => w.press({ do: "panel", panel: null })],
    ["another ticket", (w: Window) => w.select(11)],
  ])("%s leaves the ticket as it was", async (how, leave) => {
    const w = await coreWindow(10, 11);
    await w.does("sendBack");
    await leave(w);
    await wait(1_000);
    expect(w.engine.writes).toEqual(["sendBack #10", "requeue #10"]);
    expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
    expect(w.view().ticket?.id).toBe(idOf(how === "another ticket" ? 11 : 10));
    expect(w.view().ticket?.actions.map((one) => one.action)).toEqual(["approve", "sendBack"]);
  });

  test("a change Alfred was at, once cancelled, leaves the ticket as it was too", async () => {
    for (const leave of LEAVES) {
      const w = await leftChange(leave);
      expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
      expect(w.view().bar.changing).toBeNull();
      closeCore();
    }
  });

  test("when the engine refuses, it says so, and the ticket shows as it really is", async () => {
    const w = await coreWindow(10);
    await w.does("sendBack");
    w.engine.refuses = "it is being changed";
    await w.press({ do: "cancelAlfred" });
    await wait(7_000);
    expect(w.view().notice?.text).toContain("#10: it is being changed");
    expect(w.view().ticket?.actions.map((one) => one.action)).toEqual(["tryAgain", "change"]);
    expect(w.view().bar.changing).toBeNull();
  });

  test("not when the answer to the change was lost, as Alfred may be at it", async () => {
    const w = await coreWindow(10);
    await w.does("sendBack");
    const take = w.engine.alfredRevise.bind(w.engine);
    w.engine.alfredRevise = async (change) => {
      await take(change);
      throw new Error("fetch failed");
    };
    await w.press({ do: "type", text: "Smaller" }, { do: "send" });
    await w.press({ do: "cancelAlfred" });
    expect(w.engine.writes).toEqual(["sendBack #10"]);
    await wait(1_000);
    expect(w.view().alfred.status).toContain("working on #10");
  });
});

const bar = (w: Window) => w.on.focused.includes(`"${IDS.input}"`);

describe("after a press, the caret is back in the bar's field", () => {
  /** Presses `intent` as a click would: its button has focus. */
  async function pressed(w: Window, intent: Intent) {
    w.on.focused = "the button";
    await w.press(intent);
    expect(bar(w), intent.do).toBe(true);
  }

  test("a choice, Send, File it, Cancel and the chip's x", async () => {
    const w = await coreWindow(10);
    w.engine.replies = [{ ask: "Which?", choices: ["In a list"] }, { drafts: [draft("Search")] }];
    await w.press({ do: "type", text: "Search is slow" });
    await pressed(w, { do: "send" });
    await w.step();
    await pressed(w, { do: "answer", choice: "In a list" });
    await w.step();
    await pressed(w, { do: "file" });
    await w.step();
    for (const leave of LEAVES) {
      await wait(1_000);
      await w.does("sendBack");
      await pressed(w, { do: leave });
    }
  });
});

describe("once his tickets are filed", () => {
  /** Alfred files `titles` on a window whose tickets are #10 and #11. */
  async function filed(...titles: string[]) {
    const w = await coreWindow(10, 11);
    await w.select(11);
    let next = 20;
    w.engine.write = async () => {
      w.engine.tickets.set(next, "new"); // on GitHub, for the next check to bring
      return next++;
    };
    w.engine.replies = [{ drafts: titles.map((title) => draft(title)) }];
    await w.say("Make search and menus fast");
    await w.step();
    await yesToEach(w);
    return w;
  }

  test("the chat closes, the first new one is on show, and the bar says which", async () => {
    const w = await filed("Fast search", "Fast menus");
    expect(w.view().panel).toBe("alfred"); // until he is done
    w.engine.offline = "no network"; // GitHub's check comes later
    await w.step();
    expect(w.view().panel).toBeNull();
    expect(bar(w)).toBe(true);
    const news = { text: "2 tickets filed: #20, #21", numbers: [20, 21] };
    expect(w.view().bar.filed).toEqual(news);
    expect(w.view().ticket?.id).toBe(idOf(11)); // the board hasn't it yet
    w.engine.offline = null;
    await w.press({ do: "syncNow" });
    expect(w.view().ticket?.id).toBe(idOf(20));
    await w.key("a"); // meant for the one that was on show
    expect(w.engine.writes).toEqual([]);

    await w.press({ do: "panel", panel: "alfred" });
    expect(w.view().bar.filed).toBeNull(); // the chat says it
    expect(w.view().alfred).toMatchObject({ status: news.text, filed: [20, 21] });
    await w.press({ do: "showFiled", number: 21 });
    expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(21)]);
    expect(w.has(IDS.card)).toBe(true);
    await wait(12_000);
    expect(w.view().bar.filed).toBeNull();
  });

  test("a ticket the user has turned to since stays on show", async () => {
    const w = await filed("Fast search");
    w.engine.offline = "no network";
    await w.step();
    await w.select(10);
    w.engine.offline = null;
    await w.press({ do: "syncNow" });
    expect(w.view().ticket?.id).toBe(idOf(10));
  });

  test("a ticket or log the user turned to while he files stays, and so does a closed chat", async () => {
    const w = await filed("Fast search");
    await w.select(10);
    await w.press({ do: "openLog" });
    await w.step();
    await w.press({ do: "syncNow" });
    expect([w.view().panel, w.view().log?.title]).toEqual(["log", "#10 log"]);
    expect(w.view().bar.filed?.numbers).toEqual([20]);
    closeCore();

    const left = await filed("Fast search");
    await left.key("Escape");
    await left.step();
    await left.press({ do: "syncNow" });
    expect([left.view().panel, left.view().ticket?.id]).toEqual([null, idOf(11)]);
  });

  test("its number by the bar shows it, whatever panel was open", async () => {
    const w = await filed("Fast search");
    await w.press({ do: "panel", panel: "settings" });
    await w.step();
    expect(w.view().panel).toBe("settings");
    await w.press({ do: "showFiled", number: 20 });
    expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(20)]);
    expect(w.has(IDS.card)).toBe(true);
  });

  test("the bar stops saying it at the next press on a ticket", async () => {
    const w = await filed("Fast search");
    await w.step();
    await wait(1_000);
    expect(w.view().bar.filed).not.toBeNull();
    await w.key("a");
    expect(w.engine.writes).toEqual(["approve #20"]);
    expect(w.view().bar.filed).toBeNull();
  });

  test("Cancel after a failure part-way doesn't give back words that are filed", async () => {
    const w = await filed("Fast search", "Fast menus");
    w.engine.refuse.add("Fast menus");
    await w.step();
    await w.press({ do: "cancelAlfred" });
    expect(w.view().alfred.status).toBe("Cancelled. Already filed: #20.");
    expect(w.view().bar.text).toBe("");
  });

  test("a failure part-way keeps the chat and its drafts open", async () => {
    const w = await filed("Fast search", "Fast menus");
    w.engine.refuse.add("Fast menus");
    await w.step();
    expect(w.view().panel).toBe("alfred");
    expect(w.view().alfred).toMatchObject({ filed: [20], canFile: true });
    expect(w.view().ticket?.id).toBe(idOf(11));
  });

  test("a ticket that waits to be asked about comes next, and isn't covered by the new one", async () => {
    const w = await filed("Fast search");
    await w.does("sendBack");
    expect(w.view().bar.changing).toBeNull();
    await w.step();
    await wait(1_000);
    expect(w.view()).toMatchObject({ panel: "alfred", bar: { changing: "#11" } });
    expect(w.view().ticket?.id).toBe(idOf(11));
  });
});

describe("once a change to a ticket is on GitHub", () => {
  /** #10 was sent back, and Alfred is updating it, `first` something else. */
  async function updating(first = async (_: Window) => {}) {
    const w = await coreWindow(9, 10, 11);
    await w.select(10);
    await w.does("sendBack");
    w.engine.write = async () => {
      w.engine.tickets.set(10, "awaiting_approval"); // the engine routes it before he is done
      return 10;
    };
    w.engine.replies = [{ drafts: [draft("Smaller", { number: 10 })] }];
    await w.say("Smaller");
    await w.step();
    await first(w);
    await w.press({ do: "file" });
    expect(w.view().panel).toBe("alfred"); // until he is done
    return w;
  }
  const onCard = (w: Window) => w.on.focused.includes(`"${IDS.card}"`);

  /** He finishes, and at that moment the user, whose caret was in the bar, types `words`. */
  async function typesAsItEnds(w: Window, words: string) {
    await w.engine.step();
    for (let ms = 0; ms < 2_000 && w.view().panel; ms += 10) await wait(10);
    expect(onCard(w)).toBe(true);
    for (const key of words) {
      await w.key(key);
      // The browser takes a space on a card for a click on it.
      if (key === " ") await w.press({ do: "select", ticket: w.view().ticket?.id ?? "" });
      await wait(120);
    }
  }

  test.each([
    ["words with a K and an A in them", "make a", 10],
    ["a letter that is a key by itself", "add", 10],
    ["a sentence that takes longer than a second", "add a setting so that jazz asks", 10],
    ["words, on a ticket they picked meanwhile", "add", 11],
    ["a sentence, on a ticket they picked meanwhile", "add a setting so that jazz asks", 11],
  ])("typing as he finishes presses no key: %s", async (_, words, on) => {
    const w = await updating();
    if (on !== 10) await w.select(on);
    await typesAsItEnds(w, words);
    expect(w.engine.writes).toEqual(["sendBack #10"]);
    expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(on)]);
    await wait(1_000);
    await w.key("a"); // a second after the last letter, it is a key
    expect(w.engine.writes).toEqual(["sendBack #10", `approve #${on}`]);
  });

  test("J and K move again a second after he finishes, and Escape works at once", async () => {
    const w = await updating();
    await typesAsItEnds(w, "j");
    expect(w.view().ticket?.id).toBe(idOf(10));
    await w.press({ do: "panel", panel: "settings" });
    await w.key("Escape");
    expect(w.view().panel).toBeNull();
    await wait(1_000);
    await w.key("j");
    expect(w.view().ticket?.id).toBe(idOf(11));
  });

  test("the chat closes on the ticket, the bar says so, and A and S work", async () => {
    for (const [key, write] of [
      ["a", "approve #10"],
      ["s", "sendBack #10"],
    ] as const) {
      const w = await updating();
      await w.step();
      expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(10)]);
      expect(w.view().bar.filed).toEqual({ text: "#10 is updated on GitHub.", numbers: [10] });
      expect(onCard(w)).toBe(true); // in the bar, A would be a letter
      await wait(1_000);
      await w.key(key);
      expect(w.engine.writes).toEqual(["sendBack #10", write]);
      expect(w.view().bar.filed).toBeNull();
      closeCore();
    }
  });

  test("the bar stops saying it after a few seconds", async () => {
    const w = await updating();
    await w.step();
    await wait(5_000);
    expect(w.view().bar.filed).not.toBeNull();
    await wait(6_000);
    expect(w.view().bar.filed).toBeNull();
  });

  test("a ticket the user had on show before Update makes way for it", async () => {
    const w = await updating((before) => before.select(11));
    await w.step();
    expect(w.view().ticket?.id).toBe(idOf(10));
    await w.key("a"); // meant for the one that was on show
    expect(w.engine.writes).toEqual(["sendBack #10"]);
  });

  test("a ticket the user picked while he updates stays, and A works on it", async () => {
    const w = await updating();
    await w.select(11);
    await w.step();
    expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(11)]);
    expect(w.view().bar.filed?.numbers).toEqual([10]);
    expect(onCard(w)).toBe(true);
    await wait(1_000); // the keyboard came from the bar, so what is typed first isn't a key
    await w.key("a");
    expect(w.engine.writes).toEqual(["sendBack #10", "approve #11"]);
  });

  test("a panel the user turned to stays, and so does a chat they closed", async () => {
    const w = await updating();
    await w.press({ do: "panel", panel: "settings" });
    await w.step();
    expect(w.view().panel).toBe("settings");
    await w.key("Escape");
    expect(w.view().panel).toBeNull();
    closeCore();

    const left = await updating();
    await left.key("Escape");
    left.on.focused = "elsewhere";
    await left.step();
    expect([left.view().panel, left.on.focused]).toEqual([null, "elsewhere"]);
    expect(left.view().bar.filed?.numbers).toEqual([10]);
  });

  test("the caret stays in the bar while the user types there, so no letter is taken for A", async () => {
    const w = await updating();
    await w.press({ do: "type", text: "Also a d" });
    await w.step();
    expect(w.view().panel).toBeNull();
    expect(bar(w)).toBe(true);
    expect(w.view().bar.text).toBe("Also a d");
  });

  test("and while they dictate, before the first words come", async () => {
    const w = await updating();
    await w.press({ do: "dictate" });
    await w.step();
    expect(w.view().panel).toBeNull();
    expect(bar(w)).toBe(true);
    await w.press({ do: "type", text: "Add a dark theme" });
    expect(w.view().bar.text).toBe("Add a dark theme");
    closeCore();

    const early = await updating();
    const asked = Promise.withResolvers<boolean>();
    early.engine.dictate = () => asked.promise; // the Mac hasn't answered yet
    await early.press({ do: "dictate" });
    await early.step();
    expect([early.view().panel, bar(early)]).toEqual([null, true]);
  });

  test("but not for a microphone that brought no words, or whose words are sent or gone", async () => {
    const silent = await updating();
    await silent.press({ do: "dictate" });
    await wait(4_000);
    expect(silent.view().bar.dictate.hint).not.toBeNull();
    await silent.step();
    expect(onCard(silent)).toBe(true);
    closeCore();

    const cleared = await updating();
    await cleared.press({ do: "dictate" }); // the Mac answers
    await cleared.press({ do: "type", text: "Add" }, { do: "type", text: "" });
    await cleared.step();
    expect(onCard(cleared)).toBe(true);
  });

  test("and for the question about another ticket that comes next", async () => {
    const w = await updating();
    await w.select(11);
    await w.does("sendBack");
    await w.press({ do: "type", text: "" }); // the caret is in the bar
    await w.step();
    expect(w.view()).toMatchObject({ panel: "alfred", bar: { changing: "#11" } });
    expect(bar(w)).toBe(true);
  });

  test("a failed update keeps the chat open, to try again", async () => {
    const w = await updating();
    w.engine.refuse.add("Smaller");
    await w.step();
    expect(w.view()).toMatchObject({ panel: "alfred", alfred: { canFile: true } });
  });
});

describe("Cancel gives the user's words back", () => {
  const DUMP = "Search is slow. I wait for each letter, on every list.";

  /** Alfred has drafted from DUMP, and is changing the draft to be smaller. */
  async function changing() {
    const w = await coreWindow(10);
    w.engine.replies = [{ drafts: [draft("Search")] }];
    await w.say(DUMP);
    await w.step();
    await w.say("Smaller");
    return w;
  }

  test("all they typed in that request, without the choices they pressed", async () => {
    const w = await coreWindow(10);
    w.engine.replies = [
      { ask: "Which?", choices: ["In a list"] },
      { ask: "How fast?" },
      { drafts: [draft("Search")] },
    ];
    await w.say(DUMP);
    await w.step();
    await w.press({ do: "answer", choice: "In a list" });
    await w.step();
    await w.say("100 ms");
    await w.step();
    await w.press({ do: "cancelAlfred" });
    expect(w.view().alfred.phase).toBe("cancelled");
    expect(w.view().bar.text).toBe(`${DUMP}\n100 ms`);
  });

  test("above what is in the bar already, on their own line", async () => {
    const w = await changing();
    await w.press({ do: "type", text: "Newer" }, { do: "cancelAlfred" });
    expect(w.view().alfred.phase).toBe("drafted");
    expect(w.view().bar.text).toBe("Smaller\nNewer");
    await wait(1_000);
    await w.press({ do: "cancelAlfred" }, { do: "type", text: "ok" });
    expect(w.view().alfred.phase).toBe("cancelled");
    expect(w.view().bar.text).toBe(`${DUMP}\nok`);
  });

  test.each([
    ["Undo", (w: Window) => w.does("undo")],
    ["Z", (w: Window) => w.key("z")],
    [
      "Try again",
      async (w: Window) => {
        await wait(7_000);
        await w.does("tryAgain");
      },
    ],
  ])("%s on a ticket he is changing", async (_, press) => {
    const w = await coreWindow(10);
    await w.does("sendBack");
    await w.say("Smaller");
    await press(w);
    await wait(1_000);
    expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
    expect(w.view().bar).toMatchObject({ text: "Smaller", changing: null });
  });

  test.each(LEAVES)("once, with %s on a ticket he is changing, and never again", async (leave) => {
    const w = await leftChange(leave);
    expect(w.view().bar.text).toBe("Smaller");
    await w.press({ do: "type", text: "" });
    await w.key("Escape");

    await w.does("sendBack");
    await w.press({ do: leave }); // with nothing typed
    await wait(1_000);
    expect(w.view().bar).toMatchObject({ text: "", changing: null });

    await w.does("sendBack");
    await w.key("Escape");
    await wait(7_000);
    await w.does("tryAgain");
    await wait(1_000);
    expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
    expect(w.view().bar.text).toBe("");
  });

  test("a change to the drafts comes back alone, as they stay", async () => {
    const w = await changing();
    await w.press({ do: "cancelAlfred" });
    expect(w.view().alfred.phase).toBe("drafted");
    expect(w.view().bar.text).toBe("Smaller");
  });

  test("a change he had just finished isn't given back: the drafts have it", async () => {
    const w = await coreWindow(10);
    w.engine.replies = [{ drafts: [draft("Search")] }, { drafts: [draft("Faster search")] }];
    await w.say(DUMP);
    await w.step();
    await w.say("Smaller");
    await w.engine.step(); // the window hasn't read it yet
    await w.press({ do: "cancelAlfred" });
    expect(w.view().alfred.drafts[0]?.title).toBe("Faster search");
    expect(w.view().bar.text).toBe("");
  });

  test("after the question about a ticket that waited for him to be free", async () => {
    const w = await coreWindow(10);
    await w.say(DUMP);
    await w.does("sendBack");
    await w.press({ do: "cancelAlfred" });
    await wait(1_000);
    expect(w.view().bar).toMatchObject({ text: "", changing: "#10" });
    await w.key("Escape");
    expect(w.view().bar).toMatchObject({ text: DUMP, changing: null });
  });
});

describe("a request that is over", () => {
  test.each(LEAVES)(
    "%s closes the chat, says so by the bar, and lets A and S work",
    async (leave) => {
      const w = await leftChange(leave);
      expect(w.view()).toMatchObject({ panel: null, bar: { text: "Smaller", changing: null } });
      expect(w.view().bar.filed).toEqual({ text: "Cancelled.", numbers: [] });
      expect(bar(w)).toBe(true); // not the ticket Send back was pressed on
      await w.key("a");
      expect(w.engine.writes.at(-1)).toBe("approve #10");
      expect(w.view().bar.filed).toBeNull();
    },
  );

  test("Cancel leaves another panel open, and the chat doesn't come back under it", async () => {
    const w = await coreWindow(10);
    await w.say("Something");
    await w.press({ do: "cancelAlfred" }, { do: "panel", panel: "settings" });
    expect(w.view().panel).toBe("settings");
    await w.key("Escape");
    expect(w.view().panel).toBeNull();
  });

  test("the chat stays for drafts that are left, and for what is on GitHub already", async () => {
    const w = await coreWindow(10);
    w.engine.replies = [{ drafts: [draft("Search"), draft("Menus")] }];
    w.engine.refuse.add("Menus");
    await w.say("Both are slow");
    await w.step();
    await w.say("Smaller");
    await w.press({ do: "cancelAlfred" });
    expect([w.view().panel, w.view().alfred.phase]).toEqual(["alfred", "drafted"]);
    await yesToEach(w);
    await w.step();
    await w.press({ do: "cancelAlfred" });
    expect([w.view().panel, w.view().alfred.phase]).toEqual(["alfred", "cancelled"]);
  });

  test("a pick of a ticket closes a chat with nothing left to do in it, but no other", async () => {
    const w = await coreWindow(10, 11);
    await w.say("Something");
    await w.select(11);
    expect(w.view().panel).toBe("alfred"); // he is at it
    await w.press({ do: "cancelAlfred" });
    await w.press({ do: "panel", panel: "alfred" });
    expect([w.view().panel, w.view().alfred.phase]).toEqual(["alfred", "cancelled"]);
    await w.select(10);
    expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(10)]);
    expect(w.has(IDS.card)).toBe(true);

    await w.press({ do: "panel", panel: "alfred" });
    await w.key("j");
    expect([w.view().panel, w.view().ticket?.id]).toEqual([null, idOf(11)]);
    await w.key("a");
    expect(w.engine.writes).toEqual(["approve #11"]);
  });

  test("a pick right after Cancel keeps the chat for the question that comes next", async () => {
    const w = await coreWindow(10, 11);
    await w.say("Something");
    await w.does("sendBack");
    await w.press({ do: "cancelAlfred" });
    await w.select(10);
    expect(w.view().panel).toBe("alfred");
    await wait(1_000);
    expect(w.view()).toMatchObject({ panel: "alfred", bar: { changing: "#10" } });
  });
});

test("over drafts, the change asked for and his words on it are brought in sight", async () => {
  const w = await coreWindow(10);
  w.engine.replies = [{ drafts: [draft("Search"), draft("Menus")] }];
  await w.say("Search and menus are slow");
  await w.step();
  expect(w.on.revealed.at(-1)).toContain(IDS.draft);
  await w.say("Smaller");
  expect(w.on.revealed.at(-1)).toContain(IDS.message);
  const seen = w.on.revealed.length;
  w.engine.state = { ...w.engine.state, speaking: "I'll make them" };
  await wait(1_000);
  expect(w.on.revealed.slice(seen).at(-1)).toContain(IDS.message);
  const said = w.on.revealed.length;
  w.engine.state = { ...w.engine.state, speaking: "I'll make them both smaller" };
  await wait(1_000);
  expect(w.on.revealed).toHaveLength(said); // the user may be scrolling
});

describe("a ticket the user sent back and left", () => {
  test("offers to put it back or to say what to change, and is no failure", async () => {
    const w = await coreWindow(10);
    await w.does("sendBack");
    expect(w.view().ticket?.calm).toBe(true);
    await w.key("Escape");
    await wait(7_000);
    const { ticket, groups } = w.view();
    expect(ticket?.calm).toBe(true);
    expect(ticket?.because).toBe("You sent this back. Put it back, or say what to change.");
    expect(ticket?.actions.map((one) => one.label)).toEqual(["Put it back", "Say what to change"]);
    expect(groups[0]?.cards[0]).toMatchObject({ tag: "Sent back", tone: "normal" });
    await w.does("change");
    expect(w.view()).toMatchObject({ panel: "alfred", bar: { changing: "#10" } });
    expect(bar(w)).toBe(true);
    await w.key("Escape");
    await w.does("tryAgain");
    expect(w.engine.undone).toEqual([10]);
  });
});

describe("words not sent yet", () => {
  test("are kept as they change, a question's and those from before it, and come back", async () => {
    const w = await coreWindow(10);
    await w.press({ do: "type", text: "Before." });
    expect(w.engine.unsentWords).toBe("Before.");
    await w.does("sendBack");
    await w.press({ do: "type", text: "Since." });
    expect(w.engine.unsentWords).toBe("Before. Since.");
    closeCore();
    const again = await openWith("Before. Since.", 10);
    expect(again.view().bar.text).toBe("Before. Since.");
    await again.press({ do: "send" });
    expect(again.engine.unsentWords).toBe("");
  });
});

describe("as the window opens", () => {
  test("the caret is in the bar when there are no tickets, and nowhere when there are", async () => {
    expect(bar(await coreWindow())).toBe(true);
    closeCore();
    expect((await coreWindow(10)).on.focused).toBe("");
  });
});

test("Check GitHub now says beside its button what came of it", async () => {
  const w = await coreWindow(10);
  expect(w.view().settings.synced).toBe("Checked GitHub just now");
  w.engine.offline = "no network";
  await w.press({ do: "syncNow" });
  expect(w.view().settings.synced).toBe("Couldn't check GitHub: no network");
});
