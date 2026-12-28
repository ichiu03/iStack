// What iStack left on this Mac, in the window: the question about a copy that holds work which is
// nowhere else, on its ticket, and "Clean up old leftovers" in the settings. First what the core does
// with a small engine, then what every look draws and asks for.
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Board,
  CleanedLeftovers,
  CopyQuestion,
  LeftoverItem,
  Leftovers,
} from "../../engine/src/api.ts";
import { closeCore, coreWindow, idOf, wait } from "../../test-support/core-window.ts";
import { waits } from "../../test-support/page-lists.ts";
import { sizeText } from "../src/window/core-leftovers.ts";
import type { Intent } from "../src/window/view.ts";

vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);

const HOLDS = "1 commit and 2 changed or new files (a.ts, b.ts)";

afterEach(closeCore);
vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);

const COPY: CopyQuestion = {
  ...{ attempt: 1, holds: HOLDS, print: "abc123", path: "/work/issue-10-1", going: false },
};

/** A window on #10 and #11, #10 with `copies`; the engine keeps the answers it is given. */
async function withCopies(...copies: CopyQuestion[]) {
  const w = await coreWindow(10, 11);
  const given = {
    ...{ copies, answers: [] as object[], more: {} as object, refuses: "" },
    page: {} as Partial<Board>,
  };
  const board = w.engine.board.bind(w.engine);
  Object.assign(w.engine, {
    async board() {
      const now = await board();
      const tickets = now.tickets.map((one) =>
        one.number === 10 ? { ...one, ...given.more, copies: given.copies } : one,
      );
      return { ...now, tickets, ...given.page };
    },
    async answerCopy({ number }: { number: number }, answer: object) {
      given.answers.push({ number, ...answer });
      if (given.refuses) throw new Error(`Engine answered 409: {"error":"${given.refuses}"}`);
    },
  });
  await wait(2_000);
  const card = (number: number) =>
    w
      .view()
      .groups.flatMap(({ cards }) => cards)
      .find(({ id }) => id === idOf(number));
  return { ...w, given, card };
}

describe("a copy that holds work which is nowhere else", () => {
  it("is asked about on its ticket, saying what it holds and where it is, and marked on its card", async () => {
    const { view, card } = await withCopies(COPY);
    expect(view().ticket?.copies).toEqual([
      {
        ...{ attempt: 1, path: "/work/issue-10-1" },
        text: `Not all of this ticket's work on your Mac is on GitHub: its copy holds ${HOLDS}. Keep that copy, or delete it for good?`,
        buttons: [
          { choice: "keep", label: "Keep it" },
          { choice: "delete", label: "Delete it" },
        ],
      },
    ]);
    expect([card(10)?.tag, card(11)?.tag]).toEqual(["Unsaved work", null]);
  });

  it("goes, or stays, as the user says of what they saw", async () => {
    for (const choice of ["keep", "delete"] as const) {
      const { given, press } = await withCopies(COPY);
      await press({ do: "copy", attempt: 1, choice });
      expect(given.answers).toEqual([{ number: 10, attempt: 1, print: "abc123", choice }]);
      closeCore();
    }
  });

  it("is also asked about what was saved for the next try, which is no copy", async () => {
    const saved = { ...COPY, attempt: null, path: null, print: "def456", holds: "2 commits" };
    const { view, given, press } = await withCopies(COPY, saved);
    const [first, second] = view().ticket?.copies ?? [];
    expect(first?.text).toContain("GitHub: its copy holds");
    expect(second).toMatchObject({ attempt: null, path: null });
    expect(second?.text).toBe(
      "This ticket was closed without a merge, and this isn't on GitHub: the work iStack saved for its next try: 2 commits. Keep it, in case you open the ticket again, or delete it for good?",
    );
    await press({ do: "copy", attempt: null, choice: "delete" });
    expect(given.answers).toEqual([
      { number: 10, attempt: null, print: "def456", choice: "delete" },
    ]);
    given.copies = [{ ...saved, going: true }];
    await wait(1_000);
    expect(view().ticket?.copies).toMatchObject([
      {
        text: expect.stringMatching(/^You gave up the work iStack saved .*: 2 commits\./),
        buttons: [],
      },
    ]);
  });

  it("says that its issue is closed on a ticket that is only there for this", async () => {
    const { given, card } = await withCopies(COPY);
    given.more = { state: "new", github: "closed", route: null, model: null };
    await wait(1_000);
    expect(card(10)).toMatchObject({ line: "Its issue is closed", tag: "Unsaved work" });
  });

  it("says nothing of main on a merged ticket that only asks this", async () => {
    const { given, card } = await withCopies(COPY);
    given.page = { waiting: [waits({ number: 10, title: "Ticket 10", pr: 110 }, { for: "copy" })] };
    given.more = { state: "merged", category: "shipped" };
    await wait(1_000);
    expect(card(10)).toMatchObject({ line: "Shipped", tag: "Unsaved work", tone: "normal" });
  });

  it("is in one place on the page, whatever its ticket is doing: under Needs you", async () => {
    const { given, view } = await withCopies(COPY);
    const it = { number: 10, title: "Ticket 10", pr: 110 };
    given.page = { waiting: [waits(it, { for: "copy" })] };
    const at = () =>
      view().groups.flatMap(({ category, cards }) =>
        cards.flatMap(({ id }) => (id === idOf(10) ? [category] : [])),
      );
    const states = [
      ...[
        { state: "new", category: "needs_yes" },
        { state: "running", category: "working" },
      ],
      ...[
        { state: "in_review", category: "ready" },
        { state: "merged", category: "shipped" },
      ],
    ];
    for (const more of states) {
      given.more = more;
      await wait(1_000);
      expect([more, at()]).toEqual([more, ["needs_yes"]]);
    }
  });

  it("names the try when there are several, and asks no more of one given up", async () => {
    const { view, card, given, press } = await withCopies(
      { ...COPY, going: true },
      { ...COPY, attempt: 2 },
    );
    const [first, second] = view().ticket?.copies ?? [];
    expect(first).toMatchObject({ buttons: [] });
    expect(first?.text).toMatch(
      /^You gave up the copy that try 1 worked in, .* deleted in a moment/,
    );
    expect(second?.text).toContain("the copy that try 2 worked in holds");
    await press({ do: "copy", attempt: 1, choice: "delete" });
    expect(given.answers).toEqual([]);
    given.copies = [{ ...COPY, going: true }];
    await wait(1_000);
    expect(card(10)?.tag).toBeNull();
  });

  it("says why when the engine refuses, and asks again", async () => {
    const { view, given, press } = await withCopies(COPY);
    given.refuses = "that work has changed or gone since: look at what it holds now";
    await press({ do: "copy", attempt: 1, choice: "delete" });
    expect(view().notice?.text).toBe(`Couldn't delete the unsaved work of #10: ${given.refuses}`);
    expect(view().ticket?.copies).toHaveLength(1);
  });

  it("is never given up by a press meant for the ticket that was on show before", async () => {
    const { engine, given, press, view } = await withCopies(COPY);
    await press({ do: "select", ticket: idOf(11) });
    engine.tickets.delete(11); // the board drops it, and #10 takes its place
    await press({ do: "syncNow" });
    await press({ do: "syncNow" });
    expect(view().ticket?.id).toBe(idOf(10));
    await press({ do: "copy", attempt: 1, choice: "delete" });
    expect(given.answers).toEqual([]);
    await wait(1_100);
    await press({ do: "copy", attempt: 1, choice: "delete" });
    expect(given.answers).toHaveLength(1);
  });

  it("that can't be deleted is told on its ticket", async () => {
    const { view, given, card } = await withCopies();
    expect(view().ticket).toMatchObject({ copies: [], notDeleted: null });
    given.more = { not_deleted: "couldn't delete /work/x: Permission denied" };
    await wait(1_000);
    expect(view().ticket?.notDeleted).toMatch(/couldn't delete all .*: couldn't delete \/work\/x/);
    expect(card(10)?.tag).toBeNull();
    // Closed without a merge, it is only there for this.
    given.more = { ...given.more, state: "new", github: "closed", category: "working" };
    given.page = { waiting: [] };
    await wait(1_000);
    expect(card(10)).toMatchObject({ line: "Its issue is closed", tag: "Not all deleted" });
  });
});

const item = (id: string, state: LeftoverItem["state"], kb = 1_000_000): LeftoverItem => ({
  ...{ id, state, kb, what: `Thing ${id}`, path: `/x/${id}` },
  holds: state === "unsaved" ? HOLDS : null,
});
const FOUND: Leftovers = {
  items: [item("a", "clean"), item("b", "unsaved"), item("c", "unknown"), item("d", "clean", 10)],
  ...{ free_kb: 40_000_000, simulators: [{ name: "iPhone 17, iOS 26.1", kb: 3_000_000 }] },
};
const EMPTY: Leftovers = { items: [], free_kb: 42_000_000, simulators: [] };

async function withLeftovers(cleaned: Partial<CleanedLeftovers> = {}) {
  const w = await coreWindow(10);
  const asked: object[] = [];
  const answer = { deleted: 2, freed_kb: 1_000_010, failed: [], now: EMPTY, ...cleaned };
  const engine = Object.assign(w.engine, {
    leftovers: async () => FOUND,
    async cleanLeftovers(ids: object) {
      asked.push(ids);
      return answer;
    },
  });
  return { ...w, engine, asked, leftovers: () => w.view().settings.leftovers };
}
const FIND: Intent = { do: "findLeftovers" };
const CLEAN: Intent = { do: "cleanLeftovers" };
const tick = (id: string): Intent => ({ do: "tickLeftover", id });

describe("cleaning up old leftovers", () => {
  it("looks only when asked, and deletes nothing by looking", async () => {
    const { leftovers, press, asked } = await withLeftovers();
    const nothing = { summary: null, items: [], cleanLabel: null };
    expect(leftovers()).toMatchObject({ ...nothing, findLabel: "Clean up old leftovers" });
    await press(FIND);
    expect(leftovers()).toMatchObject({
      ...{ summary: "4 leftovers, 3.1 GB. 41.0 GB free on this Mac.", busy: null, error: null },
      ...{ findLabel: "Look again", cleanLabel: "Delete 2, 1.0 GB" },
      simulators: ["iPhone 17, iOS 26.1: 3.1 GB"],
    });
    expect(leftovers().items.map(({ id, tick: on, size }) => [id, on, size])).toEqual([
      ...[
        ["a", null, "1.0 GB"],
        ["b", false, "1.0 GB"],
      ],
      ...[
        ["c", false, "1.0 GB"],
        ["d", null, "under 1 MB"],
      ],
    ]);
    expect(leftovers().items[1]?.note).toBe(
      `Not on GitHub: ${HOLDS}. It stays unless you tick it.`,
    );
    expect(asked).toEqual([]);
  });

  it("deletes the clean ones, and one that isn't only when it is ticked", async () => {
    const { leftovers, press, asked } = await withLeftovers();
    await press(FIND, CLEAN);
    await wait();
    await press(FIND);
    await press(tick("b"), tick("c"), tick("c"));
    expect(leftovers().cleanLabel).toBe("Delete 3, 2.0 GB");
    await press(CLEAN);
    expect(asked).toEqual([{ shown: ["a", "d"], yes: ["b"] }]);
    expect(leftovers()).toMatchObject({
      ...{ items: [], cleanLabel: null, error: null },
      summary: "Nothing is left over. 43.0 GB free on this Mac.",
    });
  });

  it("forgets the ticks once it has looked again", async () => {
    const { leftovers, press } = await withLeftovers();
    await press(FIND);
    await press(tick("b"));
    await press(FIND);
    expect(leftovers().items.map((one) => one.tick)).toEqual([null, false, false, null]);
  });

  it("says what went, what couldn't and what changed since", async () => {
    const failed = ["couldn't delete /x/d: permission denied"];
    const now = { ...EMPTY, items: [item("b2", "unsaved"), item("d", "clean", 10)] };
    now.items = now.items.map((one) => ({ ...one, path: one.path.slice(0, "/x/b".length) }));
    const { leftovers, press } = await withLeftovers({
      ...{ deleted: 1, failed, freed_kb: 1_000_000, now },
    });
    await press(FIND);
    await press(tick("b"));
    await press(CLEAN);
    expect(leftovers().said).toBe(
      "Deleted 1, which freed 1.0 GB. 1 changed since you saw the list, so nothing was done to it.",
    );
    expect(leftovers().error).toBe(`Couldn't delete 1: ${failed[0]}`);
  });

  it("says of what had simply gone that it had gone, not that it changed", async () => {
    const { leftovers, press } = await withLeftovers({ deleted: 0, freed_kb: 0 });
    await press(FIND);
    await press(tick("b"), tick("c"));
    await press(CLEAN);
    expect(leftovers().said).toBe("Nothing was deleted. 4 had gone already.");
  });

  it("needs a tick for one the user chose to keep, and says that they did", async () => {
    const { engine, leftovers, press, asked } = await withLeftovers();
    const kept = { ...item("k", "kept"), holds: "1 commit" };
    engine.leftovers = async () => ({ ...FOUND, items: [kept, { ...kept, id: "l", holds: null }] });
    await press(FIND);
    expect(leftovers()).toMatchObject({
      cleanLabel: null,
      items: [
        {
          tick: false,
          note: "You chose to keep it. Not on GitHub: 1 commit. It stays unless you tick it.",
        },
        { tick: false, note: "You chose to keep it. It stays unless you tick it." },
      ],
    });
    await press(tick("k"), CLEAN);
    expect(asked).toEqual([{ shown: [], yes: ["k"] }]);
  });

  it("does one thing at a time, and says which", async () => {
    const { engine, leftovers, press, asked } = await withLeftovers();
    let found = (_: Leftovers) => {};
    engine.leftovers = () =>
      new Promise((resolve) => {
        found = resolve;
      });
    await press(FIND);
    expect(leftovers().busy).toBe("Looking for leftovers…");
    await press(CLEAN);
    expect(asked).toEqual([]);
    found(FOUND);
    await wait();
    expect(leftovers().busy).toBeNull();
  });

  it("says why it couldn't look, and what it knew stays", async () => {
    const { engine, leftovers, press } = await withLeftovers();
    await press(FIND);
    engine.leftovers = () => Promise.reject(new Error('Engine answered 500: {"error":"no disk"}'));
    await press(FIND);
    expect(leftovers()).toMatchObject({
      error: "Couldn't look for leftovers: no disk",
      busy: null,
    });
    expect(leftovers().items).toHaveLength(4);
  });

  it("gives sizes as the Mac does", () => {
    expect([0, 1_000, 500_000, 1_200_000].map(sizeText)).toEqual([
      ...["under 1 MB", "1 MB", "512 MB", "1.2 GB"],
    ]);
  });
});
