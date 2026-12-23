// Words left in the bar before Send back: they never go into the ticket being changed, come back once
// that is over, and are never lost or there twice.
import { afterEach, describe, expect, test, vi } from "vitest";
import { draft } from "../../test-support/alfred-bridge-fake.ts";
import { closeCore, coreWindow, openOn, openWith, wait } from "../../test-support/core-window.ts";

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

/** The answer to the next change is lost, though Alfred `takes` it or not. */
function loseChange({ engine }: Window, takes = true) {
  const real = engine.alfredRevise.bind(engine);
  engine.alfredRevise = async (change) => {
    engine.alfredRevise = real;
    if (takes) await real(change);
    throw new Error("fetch failed");
  };
}

/** Closes the window and opens it again on the same engine. */
async function reopened({ engine }: Window) {
  closeCore();
  return openOn(engine);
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
    const w = await sentBack();
    loseChange(w);
    await w.say("Smaller");
    await cancel(w);
    expect(w.view().bar.text).toBe("Before. Smaller");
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
    loseChange(w, false);
    await w.say("Smaller");
    await wait(2_000);
    atBar(w, "Smaller", "#10");
    await cancel(w);
    atBar(w, "Before. Smaller", null);
  });

  test("an answer that arrived is given back by a Cancel pressed before that shows", async () => {
    const w = await changing({ ask: "How small?" });
    await w.step();
    const real = w.engine.alfredSend.bind(w.engine);
    w.engine.alfredSend = async (send) => {
      await real(send);
      throw new Error("fetch failed");
    };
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
  ] as const)("with %s, are there when it is asked about again", async (_, end, again) => {
    const w = await sentBack();
    await type(w, "Since.");
    await end(w);
    await wait(7_000);
    expect(w.view().bar.text).toBe("Before. Since.");
    await w.does(again);
    atBar(w, "Since.", "#10");
    await w.press({ do: "send" });
    expect(w.engine.sent("alfredRevise")).toMatchObject([{ number: 10, text: "Since." }]);
  });

  test("are set aside when another ticket is asked about, or once they were changed", async () => {
    const w = await sentBack();
    await type(w, "Since.");
    await cancel(w);
    await w.select(11);
    await w.does("sendBack");
    atBar(w, "", "#11");
    await cancel(w);
    await type(w, "Before. Since. And a new thought");
    await w.select(10);
    await w.does("sendBack");
    atBar(w, "", "#10");
    await cancel(w);
    expect(w.view().bar.text).toBe("Before. Since. And a new thought");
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
    const again = await openOn(w.engine);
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

/** What the user, Alfred and the network can do next. */
const MOVES: ((w: Window, chance: (n: number) => number) => unknown)[] = [
  (w) => w.press({ do: "send" }),
  (w) => w.press({ do: "send" }),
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
  (w) => loseChange(w),
  (w) => loseChange(w, false),
  (w) => w.step(),
  (w, chance) => {
    const number = w.engine.state.revises?.number ?? null;
    const replies = [{ ask: "Which?" }, { fail: "No." }, { drafts: [draft("One", { number })] }];
    w.engine.replies = replies.slice(chance(3)).slice(0, 1);
    return w.step();
  },
];

/** Follows each word from the key press on, and checks after every move that it is where it should be. */
class Ledger {
  /** The ticket on the chip when each word was typed. */
  typedFor = new Map<string, string | null | undefined>();
  /** The words of requests that are over: another request takes their place. */
  #spent = new Set<string>();

  type(w: Window) {
    const word = `w${this.typedFor.size}`;
    this.typedFor.set(word, w.view().bar.changing);
    return type(w, `${w.view().bar.text} ${word}`.trim());
  }

  check(w: Window, trail: string): void {
    const { state, unsentWords } = w.engine;
    const { bar } = w.view();
    const at = `${trail}: "${unsentWords}" ${state.phase}`;
    const said = state.messages.flatMap(({ from, text }) => (from === "user" ? wordsIn(text) : []));
    const givenBack = state.phase === "cancelled" && !state.filed.length;
    this.#onePlace(wordsIn(unsentWords), givenBack ? [] : said, at);
    if (OVER.includes(state.phase) && !givenBack) for (const word of said) this.#spent.add(word);
    // With no ticket at the bar, nothing is hidden.
    if (!bar.changing && state.phase !== "filing") expect(bar.text, at).toBe(unsentWords);
    if (state.revises) this.#onlyFor(`#${state.revises.number}`, said, at);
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
const OVER = ["filed", "failed", "cancelled"];

test.each(Array.from({ length: 60 }, (_, i) => i + 1))(
  "whatever happens, each word is in one place, and in no ticket it wasn't typed for (%i)",
  async (seed) => {
    const chance = chances(seed * 7_919);
    const ledger = new Ledger();
    const trail: number[] = [];
    let w = await coreWindow(10, 11);
    for (let turn = 0; turn < 60; turn++) {
      const move = chance(MOVES.length + 8);
      trail.push(move);
      if (move === MOVES.length) w = await reopened(w);
      else if (move > MOVES.length) await ledger.type(w);
      else await MOVES[move]?.(w, chance);
      await wait(1_000);
      ledger.check(w, trail.join(" "));
    }
  },
);
