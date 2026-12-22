// Alfred's half of the window against a fake Alfred: what the bar and panel show in each phase,
// what each press sends, and the races (late answers, double presses, a failure part-way).
import { beforeEach, expect, test, vi } from "vitest";
import { draft, FakeAlfred, Refused, type Reply } from "../../test-support/alfred-bridge-fake.ts";
import { type AlfredBridge, type AlfredPart, alfredPart } from "../src/window/alfred.ts";
import type { Intent } from "../src/window/view.ts";

const TICKET = { repo: "octo/demo", number: 12 };
const SEARCH: Reply = { drafts: [draft("Fast search")] };
const WHICH: Reply = { ask: "Which search is slow?", choices: ["In a list", "Across lists"] };

let fake: FakeAlfred;
let part: AlfredPart;
/** The last thing the user was shown. */
let shown: ReturnType<AlfredPart["view"]>;
const showPanel = vi.fn();
const filed = vi.fn();

/** Lets every promise that can settle do so. */
const settle = () => new Promise((done) => setTimeout(done, 0));

/** The part on this bridge, drawn after every change as the core does. */
function open(bridge: AlfredBridge = fake) {
  part = alfredPart({ bridge, changed: draw, showPanel, filed });
  draw();
}
const draw = () => {
  shown = part.view();
};

async function press(...intents: Intent[]) {
  for (const intent of intents) expect(part.handle(intent)).toBe(true);
  await settle();
}

const say = (text: string) => press({ do: "type", text }, { do: "send" });

/** Alfred finishes what he is at, and the window reads it. */
async function step() {
  await fake.step();
  await part.poll();
}

/** Drafts on screen, asked for in one clear sentence. */
async function drafted(...drafts: ReturnType<typeof draft>[]) {
  fake.replies = [{ drafts }];
  await say("Make search faster");
  await step();
  expect(shown.alfred.phase).toBe("drafted");
}

/**
 * Holds the fake's answers to `route`: each call reaches it at once, and its answer the window
 * only at `release()`, the oldest first.
 */
function hold(route: keyof AlfredBridge) {
  const waiting: (() => void)[] = [];
  const real = fake[route].bind(fake) as (body?: unknown) => Promise<unknown>;
  const held = async (body?: unknown) => {
    const answer = real(body);
    answer.catch(() => {});
    await new Promise<void>((done) => waiting.push(done));
    return answer;
  };
  Object.assign(fake, { [route]: held });
  return {
    waiting,
    async release() {
      waiting.shift()?.();
      await settle();
    },
  };
}

/** Makes the next call to `route` fail with `error`. */
function failOnce(route: keyof AlfredBridge, error: Error) {
  vi.spyOn(fake, route).mockRejectedValueOnce(error);
}

const texts = () => shown.alfred.messages.map(({ from, text }) => `${from}: ${text}`);

beforeEach(() => {
  showPanel.mockClear();
  filed.mockClear();
  fake = new FakeAlfred();
  open();
});

test("a clear request goes straight to a draft, shown as goal, reasoning and done", async () => {
  fake.replies = [SEARCH];
  await say("  Make search faster ");
  expect(fake.sent("alfredSend")).toEqual([{ text: "Make search faster" }]);
  expect(showPanel).toHaveBeenLastCalledWith(true);
  expect(shown.bar).toMatchObject({ text: "", busy: true, canSend: false });
  expect(shown.alfred).toMatchObject({
    ...{ phase: "thinking", status: "Alfred is reading the code…", canCancel: true },
    canFile: false,
  });

  await step();
  expect(shown.bar).toMatchObject({ busy: false, placeholder: "Say what to change, or file it" });
  expect(shown.alfred).toMatchObject({
    ...{ phase: "drafted", canFile: true, fileLabel: "File it", choices: [], error: null },
    drafts: [
      {
        ...{ title: "Fast search", goal: "Fast search, so it helps." },
        reasoning: "People asked for it.",
        done: [{ id: "C1", text: "Fast search works", check: "unit test" }],
      },
    ],
  });
  expect(fake.sent("alfredFile")).toEqual([]);
});

test("the bar sends nothing while it is empty or Alfred is at work, and typing goes on", async () => {
  await say("   ");
  expect(fake.calls).toEqual([]);
  expect(shown.bar.canSend).toBe(false);
  await say("Make search faster");
  await say("and the menu");
  expect(shown.bar).toMatchObject({ text: "and the menu", canSend: false, busy: true });
  expect(fake.sent("alfredSend")).toHaveLength(1);
});

test("the text is cleared only once the engine took it, keeping what was typed since", async () => {
  const sending = hold("alfredSend");
  await say("Make search faster");
  expect(shown.bar).toMatchObject({ text: "Make search faster", busy: true, canSend: false });
  expect(shown.alfred.status).toBe("Sending to Alfred…");
  await press({ do: "send" });
  await press({ do: "type", text: "Make search faster on phones" });
  await sending.release();
  expect(shown.bar.text).toBe("on phones");
  expect(fake.sent("alfredSend")).toHaveLength(1);
});

test.each([
  [new Refused(400, "that is too long"), "That is too long. Your message wasn't sent."],
  [
    new Error("Error invoking remote method 'alfred:send': TypeError: fetch failed"),
    "Can't reach Alfred: the engine isn't answering. Your message wasn't sent.",
  ],
  [
    new Refused(503, "claude isn't installed"),
    "Alfred can't work right now. Claude isn't installed. Your message wasn't sent.",
  ],
  [new Refused(404, "not found"), "Alfred isn't available yet. Your message wasn't sent."],
  [
    new Error("Engine answered 500: <html>"),
    "Something went wrong on Alfred's side. Your message wasn't sent.",
  ],
])("a failed send keeps the text and says why: %s", async (error, why) => {
  failOnce("alfredSend", error);
  await say("Make search faster");
  expect(shown.bar).toMatchObject({ text: "Make search faster", busy: false, canSend: true });
  expect(shown.alfred).toMatchObject({ error: why, status: null });
  await part.poll(); // Alfred can be read all the same: why stays
  expect(shown.alfred.error).toBe(why);
  const sending = hold("alfredSend");
  await press({ do: "send" });
  expect(shown.alfred).toMatchObject({ error: null, status: "Sending to Alfred…" });
  await sending.release();
  expect(shown.alfred).toMatchObject({ error: null, phase: "thinking" });
});

test("C9: a question's choices are buttons, and pressing one answers that question", async () => {
  fake.replies = [WHICH, SEARCH];
  await say("Search is slow");
  await step();
  expect(shown.alfred).toMatchObject({ phase: "asking", choices: ["In a list", "Across lists"] });
  expect(texts()).toEqual(["user: Search is slow", "alfred: Which search is slow?"]);
  const { request, question } = fake.state;

  await press({ do: "type", text: "half typed" }, { do: "answer", choice: "Not offered" });
  expect(fake.sent("alfredSend")).toHaveLength(1);
  const both = { do: "answer", choice: "Across lists" } as const;
  await press(both, both); // a double press
  expect(fake.sent("alfredSend").slice(1)).toEqual([
    { text: "Across lists", request, question: question?.id },
  ]);
  expect(shown.alfred).toMatchObject({ phase: "thinking", choices: [] });
  expect(shown.bar.text).toBe("half typed");
  await step();
  expect(shown.alfred.phase).toBe("drafted");
});

test("C9: the user may type instead, and in voice mode there are no buttons", async () => {
  fake.replies = [{ ask: "Which search is slow?" }];
  await say("Search is slow");
  await step();
  expect(shown.alfred.choices).toEqual([]);
  expect(shown.bar.placeholder).toBe("Type your answer");
  const { request, question } = fake.state;
  await say("The one in a list");
  expect(fake.sent("alfredSend").at(-1)).toEqual({
    ...{ text: "The one in a list", request, question: question?.id },
  });
});

test("a question the messages don't hold yet is shown after them, once", async () => {
  fake.replies = [WHICH];
  await say("Search is slow");
  await fake.step();
  const messages = fake.state.messages.slice(0, 1);
  fake.state = { ...fake.state, messages };
  await part.poll();
  expect(texts()).toEqual(["user: Search is slow", "alfred: Which search is slow?"]);
  const ids = shown.alfred.messages.map((one) => one.id);
  expect(new Set(ids).size).toBe(2);
});

test("once drafted, sending asks for a change to the drafts", async () => {
  await drafted(draft("Fast search"));
  const { request } = fake.state;
  fake.replies = [{ drafts: [draft("Faster search")] }];
  await say("Say faster, not fast");
  expect(fake.sent("alfredSend").at(-1)).toEqual({ text: "Say faster, not fast", request });
  expect(shown.alfred).toMatchObject({ canFile: false, status: "Alfred is changing the drafts…" });
  await step();
  expect(shown.alfred.drafts.map((one) => one.title)).toEqual(["Faster search"]);
});

test("C10: File it sends the drafts the user saw, once for a double press", async () => {
  await drafted(draft("One"), draft("Two"));
  expect(shown.alfred.fileLabel).toBe("File all 2");
  const { request, version } = fake.state;
  await press({ do: "file" }, { do: "file" });
  await press({ do: "file" }); // while it files
  expect(fake.sent("alfredFile")).toEqual([{ request, version }]);
  expect(shown.alfred).toMatchObject({ phase: "filing", canFile: false, canCancel: false });
  expect(shown.bar.busy).toBe(true);
  await step();
  expect(shown.alfred).toMatchObject({ phase: "filed", status: "2 tickets filed: #14, #15" });
  await press({ do: "file" });
  expect(fake.sent("alfredFile")).toHaveLength(1);
});

test("C10: nothing is filed when the drafts changed since: it says so and shows them", async () => {
  await drafted(draft("One"));
  fake.state = { ...fake.state, version: "v9", drafts: [draft("Another")] };
  await press({ do: "file" });
  expect(fake.state).toMatchObject({ phase: "drafted", filed: [] });
  expect(shown.alfred).toMatchObject({
    ...{ phase: "drafted", canFile: true, drafts: [{ title: "Another" }] },
    error: "The drafts have changed. Read them again first.",
  });
  await press({ do: "file" });
  expect(fake.sent("alfredFile").at(-1)).toMatchObject({ version: "v9" });
  expect(shown.alfred).toMatchObject({ phase: "filing", error: null });
});

test("C10: a version read but not drawn yet is not the one filed", async () => {
  await drafted(draft("One"));
  const saw = fake.state.version;
  const slowCore = alfredPart({ bridge: fake, changed: () => {}, showPanel, filed });
  await slowCore.poll();
  expect(slowCore.view().alfred.drafts[0]?.title).toBe("One");
  fake.state = { ...fake.state, version: "v9", drafts: [draft("Another")] };
  await slowCore.poll();
  slowCore.handle({ do: "file" });
  await settle();
  expect(fake.sent("alfredFile")).toEqual([{ request: fake.state.request, version: saw }]);
  expect(fake.state.phase).toBe("drafted");
});

test("C10, C11: after a failure part-way it says which were filed, and files the rest", async () => {
  await drafted(draft("One"), draft("Two"), draft("Three"));
  fake.refuse.add("Two");
  await press({ do: "file" });
  await step();
  expect(shown.alfred).toMatchObject({
    ...{ phase: "drafted", error: 'GitHub refused "Two"', canFile: true },
    ...{ status: "Filed so far: #14. 2 still to file.", fileLabel: "File the other 2" },
  });
  expect(filed).toHaveBeenCalledTimes(1); // the first one is on GitHub: it must appear
  await part.poll();
  expect(filed).toHaveBeenCalledTimes(1);

  await press({ do: "file" });
  expect(shown.alfred.error).toBeNull();
  await step();
  expect(shown.alfred.status).toBe("3 tickets filed: #14, #15, #16");
  expect(filed).toHaveBeenCalledTimes(2);
  const [first, second] = fake.sent("alfredFile");
  expect(second).toEqual(first);
});

test("C10: when the answer to File it is lost, it says pressing again is safe", async () => {
  await drafted(draft("One"));
  failOnce("alfredFile", new Error("fetch failed"));
  await press({ do: "file" });
  expect(shown.alfred.error).toContain("nothing is filed twice");
  expect(shown.alfred.canFile).toBe(true);
});

test("C11: the core hears once that tickets were filed", async () => {
  await drafted(draft("One"));
  await press({ do: "file" });
  fake.state = { ...fake.state, filed: [14] }; // written, but he isn't done
  await part.poll();
  expect(filed).not.toHaveBeenCalled();
  await step();
  await part.poll();
  await part.poll();
  expect(filed).toHaveBeenCalledTimes(1);
  await drafted(draft("Two"));
  await press({ do: "file" });
  await step();
  expect(filed).toHaveBeenCalledTimes(2);
});

test("C12: Send back asks what to change in that ticket, then revises it on a yes", async () => {
  await press({ do: "type", text: "Something else" });
  part.revise(TICKET, "#12");
  expect(showPanel).toHaveBeenLastCalledWith(true);
  expect(shown.bar).toMatchObject({ text: "", placeholder: "What should change in #12?" });
  expect(texts()).toEqual(["alfred: What should change in #12?"]);
  expect(shown.alfred).toMatchObject({ phase: "asking", canCancel: true, canFile: false });

  fake.replies = [{ drafts: [draft("Undo a list", { number: 12 })] }];
  await say("Ten seconds, not five");
  expect(fake.sent("alfredRevise")).toEqual([{ ...TICKET, text: "Ten seconds, not five" }]);
  expect(fake.sent("alfredSend")).toEqual([]);
  expect(shown.alfred.status).toBe("Alfred is working on #12…");
  expect(shown.bar.text).toBe("Something else"); // what was half typed is back
  await step();
  expect(shown.alfred.fileLabel).toBe("Update #12");
  await press({ do: "file" });
  await step();
  expect(shown.alfred.status).toBe("#12 is updated on GitHub.");
  expect(filed).toHaveBeenCalledTimes(1);
});

test("C12: the user can back out, and then sends a request as before", async () => {
  await press({ do: "type", text: "Something else" });
  part.revise(TICKET, "#12");
  await press({ do: "type", text: "Ten sec" }, { do: "cancelAlfred" });
  expect(fake.calls).toEqual([]);
  expect(showPanel).toHaveBeenLastCalledWith(false);
  expect(shown.bar).toMatchObject({
    text: "Something else",
    placeholder: "Tell Alfred what you want",
  });
  expect(shown.alfred).toMatchObject({ phase: "idle", messages: [], canCancel: false });
  await press({ do: "send" });
  expect(fake.sent("alfredSend")).toEqual([{ text: "Something else" }]);
});

test("C12: a refused change stays in the bar, still about that ticket", async () => {
  part.revise(TICKET, "#12");
  failOnce("alfredRevise", new Refused(409, "#12 is running already"));
  await say("Ten seconds");
  expect(shown.alfred.error).toBe("#12 is running already. Your message wasn't sent.");
  expect(shown.bar).toMatchObject({
    text: "Ten seconds",
    placeholder: "What should change in #12?",
  });
  part.revise(TICKET, "#12"); // pressed again: nothing typed is lost
  expect(shown.bar.text).toBe("Ten seconds");
  await press({ do: "cancelAlfred" });
  await part.poll();
  expect(shown.bar.placeholder).toBe("Tell Alfred what you want"); // asked only once
});

test("C12: while Alfred is on another request, the ticket waits its turn", async () => {
  await drafted(draft("One"));
  part.revise(TICKET, "#12");
  expect(shown.alfred).toMatchObject({
    phase: "drafted",
    status: "Next: what to change in #12.",
  });
  await say("Shorter"); // about the drafts, not #12
  expect(fake.sent("alfredRevise")).toEqual([]);
  fake.replies = [{ drafts: [draft("One, shorter")] }];
  await step();
  await press({ do: "file" });
  await step();
  expect(texts()).toEqual(["alfred: What should change in #12?"]);
  expect(shown.alfred.status).toBe("1 ticket filed: #14");
  await say("Ten seconds");
  expect(fake.sent("alfredRevise")).toEqual([{ ...TICKET, text: "Ten seconds" }]);
});

test("a second ticket sent back waits while the first change is half typed", async () => {
  part.revise(TICKET, "#12");
  await press({ do: "type", text: "Ten sec" });
  part.revise({ ...TICKET, number: 20 }, "#20");
  expect(shown.bar).toMatchObject({ text: "Ten sec", placeholder: "What should change in #12?" });
  await press({ do: "cancelAlfred" });
  await part.poll();
  expect(shown.bar).toMatchObject({ text: "", placeholder: "What should change in #20?" });
});

test.each([
  ["thinking", []],
  ["asking", [WHICH]],
  ["drafted", [SEARCH]],
] as [string, Reply[]][])("Cancel works while %s", async (phase, replies) => {
  fake.replies = replies;
  await say("Make search faster");
  await step();
  expect(shown.alfred).toMatchObject({ phase, canCancel: true });
  const { request } = fake.state;
  await press({ do: "cancelAlfred" }, { do: "cancelAlfred" });
  expect(fake.sent("alfredCancel")).toEqual([{ request }]);
  expect(shown.alfred).toMatchObject({
    ...{ phase: "cancelled", status: "Cancelled.", canCancel: false, canFile: false, choices: [] },
  });
  await press({ do: "file" }, { do: "cancelAlfred" });
  expect(fake.sent("alfredFile")).toEqual([]);
  expect(fake.sent("alfredCancel")).toHaveLength(1);
  await say("Another"); // a new request
  expect(fake.sent("alfredSend").at(-1)).toEqual({ text: "Another" });
});

test("Cancel pressed before the engine has answered cancels the request it started", async () => {
  const sending = hold("alfredSend");
  await say("Make search faster");
  await press({ do: "cancelAlfred" });
  expect(shown.alfred).toMatchObject({ status: "Cancelling…", canCancel: false });
  await sending.release();
  expect(fake.sent("alfredCancel")).toEqual([{ request: fake.state.request }]);
  expect(shown.alfred.phase).toBe("cancelled");
});

test("Cancel too late says the tickets are being filed", async () => {
  await drafted(draft("One"));
  fake.state = { ...fake.state, phase: "filing" };
  await press({ do: "cancelAlfred" });
  expect(shown.alfred).toMatchObject({
    phase: "filing",
    error: "This is being filed already. Nothing was cancelled.",
  });
});

test("an answer to a question that has moved on is refused, and the new one shown", async () => {
  fake.replies = [WHICH];
  await say("Search is slow");
  await step();
  const question = { id: "q9", text: "On which device?", choices: [] };
  fake.state = { ...fake.state, question, messages: [] };
  await say("In a list");
  expect(shown.alfred.error).toBe(
    "Alfred has moved on to another question. Your message wasn't sent.",
  );
  expect(shown.bar.text).toBe("In a list");
  expect(texts()).toEqual(["alfred: On which device?"]);
});

test("a late read, from before an answer was sent, doesn't bring the old question back", async () => {
  fake.replies = [WHICH, SEARCH];
  await say("Search is slow");
  await step();
  const reads = hold("alfred");
  void part.poll(); // reads the question...
  await settle();
  await press({ do: "answer", choice: "In a list" }); // ...which is answered meanwhile
  expect(shown.alfred.phase).toBe("thinking");
  await reads.release();
  draw();
  expect(shown.alfred).toMatchObject({ phase: "thinking", choices: [] });
});

test("a late read, from an earlier request, doesn't replace the one on screen", async () => {
  await drafted(draft("One"));
  const reads = hold("alfred");
  void part.poll();
  await settle();
  await press({ do: "cancelAlfred" });
  await say("Something else");
  await reads.release();
  draw();
  expect(shown.alfred).toMatchObject({ phase: "thinking", drafts: [] });
  expect(texts()).toEqual(["user: Something else"]);
});

test("a late failed read doesn't say Alfred is gone after he has answered", async () => {
  let fail = (_: Error) => {};
  const lost = new Promise<never>((_, reject) => {
    fail = reject;
  });
  vi.spyOn(fake, "alfred").mockReturnValueOnce(lost);
  void part.poll();
  await say("Search is slow");
  fail(new Error("fetch failed"));
  await settle();
  expect(shown.alfred.status).toBe("Alfred is reading the code…");
});

test("a 409 read again waits for the read under way, then takes a fresh one", async () => {
  await drafted(draft("One"));
  const reads = hold("alfred");
  void part.poll(); // sees version 1
  await settle();
  fake.state = { ...fake.state, version: "v9", drafts: [draft("Another")] };
  await press({ do: "file" });
  expect(reads.waiting).toHaveLength(1);
  await reads.release();
  expect(reads.waiting).toHaveLength(1);
  await reads.release();
  expect(shown.alfred.drafts[0]?.title).toBe("Another");
  expect(shown.alfred.error).toBe("The drafts have changed. Read them again first.");
});

test("poll reads one at a time, and not while a write is out", async () => {
  const reads = hold("alfred");
  void part.poll();
  void part.poll();
  await settle();
  expect(fake.sent("alfred")).toHaveLength(1);
  await reads.release();
  const sending = hold("alfredSend");
  await say("Make search faster");
  await part.poll();
  expect(fake.sent("alfred")).toHaveLength(1);
  await sending.release();
  void part.poll();
  await settle();
  expect(fake.sent("alfred")).toHaveLength(2);
});

test("a reopened window picks up the request under way", async () => {
  await drafted(draft("One"));
  showPanel.mockClear();
  open();
  expect(shown.alfred.phase).toBe("idle");
  await part.poll();
  expect(shown.alfred).toMatchObject({ phase: "drafted", drafts: [{ title: "One" }] });
  expect(showPanel).toHaveBeenCalledWith(true);
  const { request, version } = fake.state;
  await press({ do: "file" });
  expect(fake.sent("alfredFile")).toEqual([{ request, version }]);
});

test("a window that hasn't read him yet learns he is busy from the refusal", async () => {
  await say("Make search faster");
  open();
  await say("Another thing");
  expect(shown.alfred).toMatchObject({
    phase: "thinking",
    error: "Alfred is on another request now, shown here. Your message wasn't sent.",
  });
  expect(shown.bar.text).toBe("Another thing");
});

test.each([
  [new Refused(404, "not found"), "Alfred isn't available yet."],
  [new Refused(503, "the sandbox is off"), "Alfred can't work right now. The sandbox is off."],
  [new Error("connect ECONNREFUSED"), "Can't reach Alfred: the engine isn't answering."],
])("Alfred away is one calm line, gone once he is back: %s", async (error, line) => {
  failOnce("alfred", error);
  await expect(part.poll()).resolves.toBeUndefined();
  expect(shown.alfred).toMatchObject({ phase: "idle", status: line, error: null });
  failOnce("alfred", error);
  failOnce("alfredSend", error);
  await part.poll();
  await say("Hello");
  expect(shown.alfred).toMatchObject({ status: null, error: expect.stringContaining(line) });
  await part.poll();
  await press({ do: "send" });
  expect(shown.alfred).toMatchObject({ status: "Alfred is reading the code…", error: null });
});

test("a request the engine lost says so, instead of an empty panel", async () => {
  await drafted(draft("One"));
  fake.state = new FakeAlfred().state;
  await part.poll();
  expect(shown.alfred).toMatchObject({ phase: "idle", drafts: [], canFile: false });
  expect(shown.alfred.error).toContain("lost this request");
});

test("why Alfred failed is shown, and the next message starts over", async () => {
  fake.replies = [{ fail: "Alfred stopped at his time limit." }];
  await say("Make search faster");
  await step();
  expect(shown.alfred).toMatchObject({
    ...{ phase: "failed", error: "Alfred stopped at his time limit.", canCancel: false },
  });
  await say("Again");
  expect(fake.sent("alfredSend").at(-1)).toEqual({ text: "Again" });
});

test("C14: a button that can't start dictation says what to press, until the user types", async () => {
  await press({ do: "dictate" });
  expect(shown.bar.dictate).toEqual({ label: "Dictate", hint: null });
  fake.dictation = false;
  await press({ do: "dictate" });
  expect(shown.bar.dictate.hint).toMatch(/microphone key, or Control twice.*Keyboard, Dictation/);
  await press({ do: "type", text: "Make" });
  expect(shown.bar.dictate.hint).toBeNull();
  failOnce("dictate", new Error("no such channel"));
  await press({ do: "dictate" });
  expect(shown.bar.dictate.hint).not.toBeNull();
});

test("the public note follows the repo", async () => {
  await drafted(draft("One"));
  expect(shown.alfred.publicNote).toBeNull();
  fake.state = { ...fake.state, public_repo: true };
  await part.poll();
  expect(shown.alfred.publicNote).toBe("This repo is public: anyone can read this ticket.");
  fake.state = { ...fake.state, drafts: [draft("One"), draft("Two")] };
  await part.poll();
  expect(shown.alfred.publicNote).toBe("This repo is public: anyone can read these tickets.");
});

test("text from Alfred reaches the view as it is, for the renderer to show as text", async () => {
  const html = '<img src=x onerror="alert(1)">';
  await drafted(draft(html));
  expect(shown.alfred.drafts[0]?.title).toBe(html);
});

test("intents that aren't his are left to the core", () => {
  const others: Intent[] = [{ do: "toggleWhy" }, { do: "syncNow" }, { do: "panel", panel: null }];
  for (const intent of others) expect(part.handle(intent)).toBe(false);
});
