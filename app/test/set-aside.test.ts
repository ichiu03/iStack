// Words left in the bar before Send back: they never go into the ticket being changed, come back once
// that is over, and are never lost or there twice.
import { afterEach, describe, expect, test, vi } from "vitest";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, openWith, wait, windowOn } from "../../test-support/core-window.ts";
import { join } from "../src/window/bar-words.ts";
import { unpack } from "../src/window/kept-words.ts";

vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);
vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
afterEach(closeCore);

type Window = Awaited<ReturnType<typeof coreWindow>>;

const type = (w: Window, text: string) => w.press({ do: "type", text });
const cancel = (w: Window) => w.press({ do: "cancelAlfred" });
const leave = (w: Window) => w.press({ do: "leaveChange" });
/** The bar holds `text`, and its chip names the ticket `changing`. */
const atBar = (w: Window, text: string, changing: string | null) =>
  expect(w.view().bar).toMatchObject({ text, changing });
const smaller = (number = 10) => ({ drafts: [draft("Smaller", { number })] });

/** "Before." is typed, then #10 is sent back. */
async function sentBack() {
  const w = await coreWindow(10, 11);
  await type(w, "Before.");
  await w.does("sendBack");
  atBar(w, "", "#10");
  return w;
}

/** The same, and Alfred is at the change, "Smaller". */
async function changing(...replies: Window["engine"]["replies"]) {
  const w = await sentBack();
  w.engine.replies = replies;
  await w.say("Smaller");
  atBar(w, "", "#10");
  return w;
}

type Route = "alfredSend" | "alfredRevise" | "alfredCancel";

/** The answer to the next `route` is lost, though Alfred `takes` it or not; or is still to come. */
function lose({ engine }: Window, route: Route, how: "takes" | "misses" | "is slow" = "takes") {
  const real = engine[route].bind(engine) as (body: object) => Promise<unknown>;
  const once = async (body: object) => {
    Object.assign(engine, { [route]: real });
    if (how !== "misses") await real(body);
    if (how === "is slow") await new Promise(() => {});
    throw new Error("fetch failed");
  };
  Object.assign(engine, { [route]: once });
}

const loseChange = (w: Window) => lose(w, "alfredRevise");

/** "Smaller" went to #10, its answer was lost and its question left, before the next read. */
async function leftUnheard() {
  const w = await sentBack();
  loseChange(w);
  await w.say("Smaller");
  await cancel(w);
  expect(w.view().bar.text).toBe("Before. Smaller");
  return w;
}

/** Closes the window and opens it again on the same engine. */
async function reopened({ engine }: Window) {
  closeCore();
  return windowOn(engine);
}

describe("words set aside at Send back", () => {
  test("stay away through a question, drafts and the filing, and are back once it is filed", async () => {
    const w = await changing({ ask: "How small?" }, smaller());
    await w.step();
    expect(w.view().bar.text).toBe("");
    await w.press({ do: "send" }); // Enter in the empty bar
    await w.say("Half");
    await w.step();
    expect(w.view().alfred.fileLabel).toBe("Update #10");
    await w.press({ do: "send" }, { do: "file" });
    expect(w.view().bar.text).toBe("");
    expect(w.engine.sent("alfredSend")).toMatchObject([{ text: "Half" }]);
    await w.step();
    atBar(w, "Before.", null);
    await w.press({ do: "send" });
    expect(w.engine.sent("alfredSend").at(-1)).toEqual({ text: "Before." });
    expect(w.engine.unsentWords).toBe("");
  });

  test.each([
    ["Cancel", cancel],
    ["the chip's x", leave],
    ["Undo", (w: Window) => w.does("undo")],
  ])("come back with the change's own words, with %s while he is at it", async (_, end) => {
    const w = await changing();
    await type(w, "Also blue");
    await end(w);
    await wait(1_000);
    atBar(w, "Before. Smaller\nAlso blue", null);
  });

  test("stay away after he failed, as the next words go to that ticket", async () => {
    const w = await changing({ fail: "No network." });
    await w.step();
    atBar(w, "", "#10");
    await cancel(w);
    atBar(w, "Before. Smaller", null);
  });

  test("stay away when Cancel is refused, as the change goes on", async () => {
    const w = await changing(smaller());
    w.engine.alfredCancel = async () => {
      throw new Error('Engine answered 409: {"error":"it is too late"}');
    };
    await leave(w);
    atBar(w, "", "#10");
    await w.does("undo");
    await wait(1_000);
    atBar(w, "", "#10");
    expect(w.engine.unsentWords).toBe("Before.");
  });

  test("stay away when only a change to the drafts is cancelled", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.say("Bluer");
    await w.select(11);
    await w.does("sendBack"); // it waits
    await cancel(w);
    expect(w.view().alfred.phase).toBe("drafted");
    atBar(w, "Bluer", "#10");
  });

  test("come back with all said in the change, when the chip's x stops one to its drafts", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.say("Bluer");
    await leave(w);
    expect(w.view().alfred.phase).toBe("cancelled");
    atBar(w, "Before. Smaller\nBluer", null);
  });

  test("wait on while another ticket's question comes right after", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.select(11);
    await w.does("sendBack");
    await w.press({ do: "file" });
    await w.step();
    await wait(1_000);
    atBar(w, "", "#11");
    await cancel(w);
    atBar(w, "Before.", null);
  });
});

describe("Cancel on the question", () => {
  test.each([
    ["Cancel", cancel],
    ["the chip's x", leave],
    ["another ticket", (w: Window) => w.select(11)],
  ])("%s keeps what was typed since, after what was set aside", async (_, end) => {
    const w = await sentBack();
    await type(w, "Since.");
    await end(w);
    atBar(w, "Before. Since.", null);
    expect(w.engine.unsentWords).toBe("Before. Since.");
  });

  /** #10's question has the bar, with "Since." typed, when #11 turns out to be sent back too. */
  async function elevenWaits() {
    const w = await coreWindow(10, 11);
    await type(w, "Before.");
    await w.select(11);
    const real = w.engine.sendBack;
    let answer = () => {};
    w.engine.sendBack = async (key) => {
      await new Promise<void>((done) => {
        answer = done;
      });
      await real(key);
    };
    await w.does("sendBack"); // slow to be answered
    w.engine.sendBack = real;
    await w.select(10);
    await wait(1_000);
    await w.does("sendBack");
    await type(w, "Since.");
    answer();
    await wait();
    atBar(w, "Since.", "#10");
    return w;
  }

  test("keeps it for later when another ticket is asked about next", async () => {
    const w = await elevenWaits();
    await cancel(w);
    await wait(1_000);
    atBar(w, "", "#11");
    expect(w.engine.unsentWords).toBe("Before. Since.");
    await cancel(w);
    atBar(w, "Before. Since.", null);
  });

  test("shows it all once the user types on before that question", async () => {
    const w = await elevenWaits();
    await cancel(w);
    atBar(w, "", null);
    await type(w, "Now.");
    atBar(w, "Before. Since. Now.", null);
  });

  test("over a failed change to another ticket, no words of one go to the other", async () => {
    const w = await changing({ fail: "No network." });
    await w.step();
    await type(w, "for ten");
    await w.select(11);
    await w.does("sendBack");
    atBar(w, "", "#11");
    await type(w, "for eleven");
    await cancel(w);
    atBar(w, "for ten", "#10");
    expect(w.engine.unsentWords).toContain("for eleven");
    await cancel(w);
    expect(w.view().bar.changing).toBeNull();
    for (const words of ["Before.", "Smaller", "for ten", "for eleven"])
      expect(w.view().bar.text.split(words)).toHaveLength(2);
  });
});

test("a question that gives way to a new request leaves all its words in sight", async () => {
  const w = await sentBack();
  await w.engine.alfredSend({ text: "From elsewhere" });
  await wait(1_000);
  atBar(w, "Before.", null);
  expect(w.view().alfred.status).toContain("Next, once your text is sent or cleared");
});

describe("when the answer to a change is lost", () => {
  test("words typed on stay for the ticket, and those set aside stay away", async () => {
    const w = await sentBack();
    loseChange(w);
    await w.say("Smaller");
    expect(w.view().bar.text).toBe("Smaller");
    await type(w, "Smaller please");
    await wait(1_000);
    atBar(w, "please", "#10");
    await cancel(w);
    expect(w.view().bar.text).toBe("Before. Smaller\nplease");
  });

  test.each([
    ["", "Before. Smaller"],
    [" more", "Before. more Smaller"],
  ])("a question left then, with '%s' typed on, has nothing twice", async (more, back) => {
    const w = await leftUnheard();
    await type(w, `Before. Smaller${more}`);
    await wait(1_000);
    atBar(w, "", "#10");
    await cancel(w);
    expect(w.view().bar.text).toBe(back);
  });

  test("words set aside that begin like the change stay whole", async () => {
    const w = await coreWindow(10);
    await type(w, "Smaller menus");
    await w.does("sendBack");
    loseChange(w);
    await w.say("Smaller");
    await wait(1_000);
    atBar(w, "", "#10");
    await cancel(w);
    expect(w.view().bar.text).toBe("Smaller menus Smaller");
  });

  test("a change that never arrived is still there to send", async () => {
    const w = await sentBack();
    lose(w, "alfredRevise", "misses");
    await w.say("Smaller");
    await wait(2_000);
    atBar(w, "Smaller", "#10");
    await cancel(w);
    atBar(w, "Before. Smaller", null);
  });

  test("an answer that arrived is given back by a Cancel pressed before that shows", async () => {
    const w = await changing({ ask: "How small?" });
    await w.step();
    lose(w, "alfredSend");
    await w.say("Half");
    await cancel(w);
    expect(w.view().alfred.phase).toBe("cancelled");
    expect(w.view().bar.text).toBe("Before. Smaller\nHalf");
  });
});

describe("words typed for a ticket and left in the bar", () => {
  test.each([
    ["Escape", (w: Window) => w.key("Escape"), "change"],
    ["Cancel", cancel, "sendBack"],
  ] as const)("with %s, are set aside when it is asked about again", async (_, end, again) => {
    const w = await sentBack();
    await type(w, "Since.");
    await end(w);
    await wait(7_000);
    expect(w.view().bar.text).toBe("Before. Since.");
    await w.does(again);
    atBar(w, "", "#10");
    await w.say("Smaller");
    atBar(w, "", "#10");
    await cancel(w);
    atBar(w, "Before. Since. Smaller", null);
  });

  test("and those of a cancelled change are set aside at the next Send back too", async () => {
    const w = await changing();
    await cancel(w);
    await wait(7_000);
    await w.does("sendBack");
    atBar(w, "", "#10");
    const again = await reopened(w);
    atBar(again, "Before. Smaller", null);
  });

  test("stay out of it once that question is left, too", async () => {
    const w = await changing({ fail: "No network." });
    await w.step();
    await type(w, "for ten");
    await w.does("change"); // from the start
    atBar(w, "", "#10");
    await w.key("Escape");
    atBar(w, "", "#10"); // what failed goes on
    await cancel(w);
    atBar(w, "Before. for ten Smaller", null);
  });
});

describe("typed while the change is filed", () => {
  async function filing() {
    const w = await changing(smaller());
    await w.step();
    await type(w, "Also blue");
    await w.press({ do: "file" });
    atBar(w, "Also blue", null);
    await type(w, "Also blue Dark mode");
    return w;
  }

  test("is for a new request: the next Send back on that ticket sets it aside", async () => {
    const w = await filing();
    await w.step();
    atBar(w, "Before. Also blue Dark mode", null);
    w.engine.tickets.set(10, "awaiting_approval");
    await wait(7_000);
    await w.select(10);
    await w.does("sendBack");
    atBar(w, "", "#10");
  });

  test("is set aside when GitHub refuses, and what was typed for the ticket is not", async () => {
    const w = await filing();
    w.engine.refuse.add("Smaller");
    await w.step();
    atBar(w, "Also blue", "#10");
    await w.press({ do: "send" });
    expect(w.engine.sent("alfredSend")).toMatchObject([{ text: "Also blue" }]);
    await wait(1_000);
    await leave(w);
    atBar(w, "Before. Dark mode Smaller\nAlso blue", null);
  });
});

describe("when the answer to a cancel is lost", () => {
  test.each([
    ["Cancel", cancel],
    ["the chip's x", leave],
    ["Undo", (w: Window) => w.does("undo")],
  ])("with %s, the words are back once it shows that he took it", async (_, end) => {
    const w = await changing();
    lose(w, "alfredCancel");
    await end(w);
    await wait(2_000);
    expect(w.engine.state.phase).toBe("cancelled");
    atBar(w, "Before. Smaller", null);
    expect(w.engine.unsentWords).toBe("Before. Smaller");
    await wait(5_000);
    expect(w.engine.tickets.get(10)).toBe("awaiting_approval");
  });

  test("so are a new request's", async () => {
    const w = await coreWindow(10);
    await w.say("Smaller");
    lose(w, "alfredCancel");
    await cancel(w);
    await cancel(w); // refused, as it was cancelled the first time
    atBar(w, "Smaller", null);
    await wait(2_000);
    atBar(w, "Smaller", null);
  });

  test("so is what was said to change the drafts, and then the rest", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.say("Bluer");
    lose(w, "alfredCancel");
    await cancel(w);
    await wait(2_000);
    atBar(w, "Bluer", "#10");
    lose(w, "alfredCancel");
    await cancel(w);
    await wait(2_000);
    atBar(w, "Before. Smaller\nBluer", null);
  });

  test("so is all of it when the x's second cancel is the one lost", async () => {
    const w = await changing(smaller());
    await w.step();
    await w.say("Bluer");
    const real = w.engine.alfredCancel.bind(w.engine);
    w.engine.alfredCancel = async (body) => {
      w.engine.alfredCancel = real;
      lose(w, "alfredCancel");
      return real(body);
    };
    await leave(w);
    await wait(2_000);
    expect(w.engine.state.phase).toBe("cancelled");
    atBar(w, "Before. Smaller\nBluer", null);
  });

  test("a cancel he never got gives nothing back, and the change goes on", async () => {
    const w = await changing(smaller());
    lose(w, "alfredCancel", "misses");
    await cancel(w);
    await w.step();
    atBar(w, "", "#10");
    await w.press({ do: "file" });
    await w.step();
    atBar(w, "Before.", null);
    expect(w.engine.unsentWords).toBe("Before.");
    await cancel(w);
    await w.say("Another");
    await wait(2_000);
    expect(w.engine.unsentWords).toBe("");
  });

  test("they don't go into the change to another ticket sent since", async () => {
    const w = await changing({ fail: "No network." });
    await w.step();
    await w.select(11);
    lose(w, "alfredCancel");
    await cancel(w);
    await w.does("sendBack");
    await w.say("Greener");
    await wait(2_000);
    atBar(w, "", "#11");
    await cancel(w);
    for (const words of ["Before.", "Smaller", "Greener"])
      expect(w.view().bar.text.split(words)).toHaveLength(2);
  });

  test("a window opened again before the answer gives them back once", async () => {
    const w = await changing();
    lose(w, "alfredCancel", "is slow");
    await cancel(w);
    const again = await reopened(w);
    atBar(again, "Smaller\nBefore.", null);
    expect(again.engine.unsentWords).toBe("Smaller\nBefore.");
    atBar(await reopened(again), "Smaller\nBefore.", null);
  });
});

describe("a change whose answer was lost is not there twice", () => {
  test("when Send is pressed again before the next read", async () => {
    const w = await leftUnheard();
    await w.press({ do: "send" });
    atBar(w, "", "#10");
    expect(w.engine.unsentWords).toBe("Before.");
  });

  test("nor when that second send is lost too", async () => {
    const w = await leftUnheard();
    lose(w, "alfredSend", "misses");
    await w.press({ do: "send" });
    await wait(1_000);
    atBar(w, "", "#10");
    expect(w.engine.unsentWords).toBe("Before.");
  });

  test("when the user types on and sends another ticket back", async () => {
    const w = await leftUnheard();
    await type(w, "Before. Smaller Later.");
    await w.select(11);
    await w.does("sendBack");
    await wait(1_000);
    atBar(w, "", "#10");
    expect(w.engine.unsentWords).toBe("Before. Later.");
  });

  test("and one that never arrived isn't taken for the next one that did", async () => {
    const w = await sentBack();
    lose(w, "alfredRevise", "misses");
    await w.say("Smaller");
    await cancel(w);
    await w.does("change");
    loseChange(w);
    await w.say("Bluer");
    await wait(1_000);
    atBar(w, "", "#10");
    expect(w.engine.unsentWords).toBe("Before. Smaller");
  });

  test("nor a request with a tab in it, which the engine makes a space", async () => {
    const w = await coreWindow(10);
    lose(w, "alfredSend");
    await w.say("Much\tsmaller");
    const [said] = w.engine.state.messages;
    const messages = said ? [{ ...said, text: "Much smaller" }] : [];
    w.engine.state = { ...w.engine.state, messages };
    await wait(1_000);
    atBar(w, "", null);
  });

  test.each(["takes", "is slow"] as const)("over a restart, when the engine %s", async (how) => {
    const w = await sentBack();
    lose(w, "alfredRevise", how);
    await w.say("Smaller");
    const again = await reopened(w);
    atBar(again, "", "#10");
    expect(again.engine.unsentWords).toBe("Before.");
  });

  test("nor is a new request, over a restart", async () => {
    const w = await coreWindow(10);
    lose(w, "alfredSend", "is slow");
    await w.say("Smaller");
    atBar(await reopened(w), "", null);
    expect(w.engine.unsentWords).toBe("");
  });

  test("but one that never arrived is back after a restart, as plain words", async () => {
    const w = await sentBack();
    lose(w, "alfredRevise", "misses");
    await w.say("Smaller");
    const again = await reopened(w);
    atBar(again, "Before. Smaller", null);
    expect(again.engine.unsentWords).toBe("Before. Smaller");
  });
});

describe("over a restart", () => {
  test("words set aside stay away from the change that goes on, and come back after it", async () => {
    const w = await changing(smaller());
    await type(w, "Also blue");
    const again = await reopened(w);
    atBar(again, "Also blue", "#10");
    await again.step();
    await again.press({ do: "send" });
    expect(again.engine.sent("alfredSend")).toMatchObject([{ text: "Also blue" }]);
    const third = await reopened(again);
    atBar(third, "", "#10");
    await cancel(third);
    await wait(1_000);
    await cancel(third);
    expect(third.view().bar.changing).toBeNull();
    expect(third.view().bar.text).toContain("Before.");
  });

  test("a change that ended meanwhile gives them back at once, as plain words", async () => {
    const w = await changing(smaller());
    await type(w, "Also blue");
    await w.engine.step();
    const { request = "", version = "" } = w.engine.state as { request: string; version: string };
    closeCore();
    await w.engine.alfredFile({ request, version });
    await w.engine.step();
    const again = await windowOn(w.engine);
    atBar(again, "Before. Also blue", null);
    expect(again.engine.unsentWords).toBe("Before. Also blue");
  });

  test("words read before Alfred is don't go to the ticket he turns out to be changing", async () => {
    const w = await changing(smaller());
    const real = w.engine.alfred.bind(w.engine);
    w.engine.alfred = async () => {
      throw new Error("fetch failed");
    };
    const again = await reopened(w);
    expect(again.view().bar.text).toBe("Before.");
    w.engine.alfred = real;
    await wait(1_000);
    atBar(again, "", "#10");
    expect(again.engine.unsentWords).toBe("Before.");
  });

  test.each([
    "one\u001ftwo\u001fthree",
    ' {"is":"istack-unsent-words"}\n',
    '{"a":1}',
    "null",
    "[1]",
  ])("%j comes back whole, in the bar and set aside", async (odd) => {
    const w = await coreWindow(10);
    await type(w, odd);
    const again = await reopened(w);
    atBar(again, odd, null);
    await again.does("sendBack");
    again.engine.replies = [smaller()];
    await again.say("Smaller");
    await type(again, odd);
    const third = await reopened(again);
    atBar(third, odd, "#10");
    expect(unpack(third.engine.unsentWords).pieces.map((one) => one.text)).toEqual([odd, odd]);
  });

  test("a question's words, with nothing under way, are all in the bar", async () => {
    const w = await openWith("Before. Since.", 10);
    atBar(w, "Before. Since.", null);
  });
});

/** A repeatable stream of numbers below `n`. */
function chances(seed: number) {
  let at = seed;
  return (n: number) => {
    at = (at * 48_271) % 2_147_483_647;
    return at % n;
  };
}

/** The words in `text`, each of which this test types once only. */
const wordsIn = (text: string) => text.match(/w\d+/g) ?? [];

const LOST: Route[] = ["alfredSend", "alfredRevise", "alfredRevise", "alfredCancel"];

/** The app is closed before the answer to `press` comes, and opened again. */
async function closedDuring(w: Window, route: Route, press: (w: Window) => unknown) {
  const { engine } = w;
  const real = engine[route];
  lose(w, route, "is slow");
  await press(w);
  Object.assign(engine, { [route]: real }); // when nothing was sent
  return reopened(w);
}
const send = (w: Window) => w.press({ do: "send" });

/** What the user, Alfred and the network can do next; an opened window takes the place of the last. */
const MOVES: ((w: Window, chance: (n: number) => number) => unknown)[] = [
  send,
  send,
  cancel,
  leave,
  (w) => w.press({ do: "file" }),
  (w) => w.key("Escape"),
  (w) => w.select(10),
  (w) => w.select(11),
  (w) => w.does("sendBack"),
  (w) => w.does("sendBack"),
  (w) => w.does("change"),
  (w) => w.does("undo"),
  (w) => w.does("tryAgain"),
  (w, chance) => lose(w, LOST[chance(4)] ?? "alfredSend"),
  (w, chance) => lose(w, LOST[chance(4)] ?? "alfredSend", "misses"),
  (w) => w.engine.refuse.add("One"),
  (w) => w.engine.step(),
  (w, chance) => {
    const number = w.engine.state.revises?.number ?? null;
    const replies = [{ ask: "Which?" }, { fail: "No." }, { drafts: [draft("One", { number })] }];
    w.engine.replies = replies.slice(chance(3)).slice(0, 1);
    return w.engine.step();
  },
  reopened,
  (w) => closedDuring(w, "alfredCancel", cancel),
  (w) => closedDuring(w, w.view().bar.changing ? "alfredRevise" : "alfredSend", send),
];

const isWindow = (made: unknown): made is Window =>
  typeof made === "object" && made !== null && "engine" in made;

const keptBy = ({ engine }: Window) => join(unpack(engine.unsentWords).pieces);

/** Follows each word from the key press on, and checks that it is where it should be. */
class Ledger {
  /** The ticket on the chip when each word was typed; none once that ticket is asked about anew. */
  typedFor = new Map<string, string | null | undefined>();
  /** The words of requests that are over: another request takes their place. */
  #spent = new Set<string>();
  #asked = "";

  type(w: Window) {
    const word = `w${this.typedFor.size}`;
    this.typedFor.set(word, w.view().bar.changing);
    return type(w, `${w.view().bar.text} ${word}`.trim());
  }

  /** After every move, however soon the next one comes. */
  note(w: Window): void {
    const { state } = w.engine;
    if (["filed", "failed"].includes(state.phase)) this.#over(w);
    this.#askedAnew(w);
    if (state.revises && state.phase !== "cancelled")
      this.#onlyFor(`#${state.revises.number}`, saidIn(w), JSON.stringify(state));
  }

  #over(w: Window): void {
    for (const word of saidIn(w)) this.#spent.add(word);
  }

  /** Nothing typed before a question about a ticket is for that ticket. */
  #askedAnew(w: Window): void {
    const { id = "" } = w.view().alfred.messages[0] ?? {};
    const asked = id.startsWith("revise:") ? id : "";
    if (asked && asked !== this.#asked)
      for (const word of wordsIn(keptBy(w))) this.typedFor.set(word, null);
    this.#asked = asked;
  }

  /** Once the window has read where he stands. */
  check(w: Window, trail: string): void {
    const { state, unsentWords } = w.engine;
    const { bar } = w.view();
    const at = `${trail}: "${unsentWords}" ${state.phase}`;
    const givenBack = state.phase === "cancelled" && !state.filed.length;
    if (state.phase === "cancelled" && !givenBack) this.#over(w);
    this.#onePlace(wordsIn(keptBy(w)), givenBack ? [] : saidIn(w), at);
    // With no ticket at the bar, nothing is hidden.
    if (!bar.changing && state.phase !== "filing") expect(bar.text, at).toBe(keptBy(w));
  }

  #onePlace(kept: string[], said: string[], at: string): void {
    const found = [...kept, ...said];
    expect(new Set(found).size, `twice, ${at}`).toBe(found.length);
    const lost = [...this.typedFor.keys()].filter(
      (word) => !found.includes(word) && !this.#spent.has(word),
    );
    expect(lost, `lost, ${at}`).toEqual([]);
  }

  #onlyFor(ticket: string, said: string[], at: string): void {
    const others = said.filter((word) => this.typedFor.get(word) !== ticket);
    expect(others, `sent to ${ticket}, ${at}`).toEqual([]);
  }
}

/** The words of the request he is on, or was last. */
const saidIn = ({ engine }: Window) =>
  engine.state.messages.flatMap(({ from, text }) => (from === "user" ? wordsIn(text) : []));

test.each(Array.from({ length: 100 }, (_, i) => i + 1))(
  "whatever happens, each word is in one place, and in no ticket it wasn't typed for (%i)",
  async (seed) => {
    const chance = chances(seed * 7_919);
    const ledger = new Ledger();
    const trail: number[] = [];
    let w = await coreWindow(10, 11);
    for (let turn = 0; turn < 60; turn++) {
      const move = chance(MOVES.length + 8);
      trail.push(move);
      const made = move < MOVES.length ? await MOVES[move]?.(w, chance) : await ledger.type(w);
      if (isWindow(made)) w = made;
      ledger.note(w);
      if (chance(2)) continue; // the next move comes before the next read
      await wait(1_000);
      ledger.note(w);
      ledger.check(w, trail.join(" "));
    }
  },
);
