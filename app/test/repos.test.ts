// The window over two repos: one is on show, and what is pressed, typed or answered stays with the repo it was
// for, whichever is on show by then. No page: a core and a small engine per repo, with the same ticket numbers.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RepoView } from "../../engine/src/api.ts";
import { draft, Refused } from "../../test-support/alfred-bridge-fake.ts";
import {
  bridgeTo,
  closeCore,
  REPO as DEMO,
  pageOf,
  SmallEngine,
  wait,
} from "../../test-support/core-window.ts";
import type { IstackWindow } from "../src/bridge.ts";
import type { TicketAction } from "../src/window/view.ts";

vi.mock(
  "../src/window/h.ts",
  async () => (await import("../../test-support/drawn.ts")).nothingDrawn,
);
afterEach(closeCore);

const SECOND = "octo/second";
vi.mock("../src/looks/index.ts", async () => (await import("../../test-support/drawn.ts")).drawn);
const { startWindow } = await import("../src/window/repos.ts");

let own: SmallEngine;
let second: SmallEngine;
/** What the engine says of the second one. */
let there: Partial<RepoView>;
/** What it says of settings it can't read. */
let problem: string | null;
/** What the app keeps of the repo the user picked. */
let kept: string;
/** Repos beside those two, which nothing is asked of but Alfred. */
let more: RepoView[];
/** The repos a bridge was asked for. */
let bridges: string[];

beforeEach(() => {
  [own, second] = [new SmallEngine(), new SmallEngine()];
  second.repo = SECOND;
  for (const engine of [own, second]) {
    engine.tickets.set(10, "awaiting_approval");
    engine.tickets.set(11, "awaiting_approval");
  }
  Object.assign(second, { stateOf: second.stateOf });
  [there, problem, kept, more, bridges] = [{}, null, "", [], []];
});

const row = (repo: string, more: Partial<RepoView>): RepoView => ({
  ...{ repo, own: repo === DEMO, on: true, waiting: 0, running: 0, wrong: null, ...more },
});

/** The window, opened as the app does. */
async function open() {
  const bridge = Object.assign(bridgeTo(own), {
    repos: async () => ({ repos: [row(DEMO, {}), row(SECOND, there), ...more], problem }),
    of(repo: string) {
      bridges.push(repo);
      return repo === SECOND ? bridgeTo(second) : bridgeTo(new SmallEngine());
    },
    shownRepo: async () => kept,
    async keepShownRepo(repo: string) {
      kept = repo;
    },
  }) as unknown as IstackWindow;
  const w = await pageOf((root) => void startWindow(root, bridge));
  return {
    ...w,
    async pick(repo: string) {
      await w.press({ do: "listRepos" });
      await w.press({ do: "showRepo", repo });
      await wait(1_500); // A and S are held for a second
    },
    does: (action: TicketAction) => w.press({ do: "ticket", action }),
    /** The repo on show, by what the header says and by every ticket on the page. */
    shown() {
      const { repo, repos, groups, ticket } = w.view();
      const cards = groups.flatMap((one) => one.cards.map(({ id }) => id));
      const all = [...cards, ticket?.id ?? ""].map((id) => id.split("#")[0]);
      expect(new Set(all)).toEqual(new Set([repo]));
      expect(repos?.rows.find((one) => one.shown)?.repo).toBe(repo);
      return repo;
    },
  };
}

/** Holds an answer of the engine's back until it is let go. */
function hold<T>(answer: () => Promise<T>) {
  let go = () => {};
  const gone = new Promise<void>((done) => {
    go = done;
  });
  return { go, ask: () => gone.then(answer) };
}

it("shows one repo and only that one, and picking the other shows the other", async () => {
  const w = await open();
  expect(w.shown()).toBe(DEMO);
  await w.pick(SECOND);
  expect(w.shown()).toBe(SECOND);
  expect(w.view().repos?.open).toBe(false);
  expect(w.has("repo")).toBe(true); // the keyboard is on the name again
  await w.pick(DEMO);
  expect(w.shown()).toBe(DEMO);
});

it("with the second one off, no bridge to it is ever made and the view has no list", async () => {
  there = { on: false, waiting: 3 };
  const w = await open();
  await wait(10_000);
  expect(w.view().repos).toBeUndefined();
  expect(bridges).toEqual([]);
});

it("a yes goes to the repo on show, of two tickets with the same number", async () => {
  const w = await open();
  await w.pick(SECOND);
  await w.does("approve");
  expect([own.writes, second.writes]).toEqual([[], ["approve #10"]]);
  await w.pick(DEMO);
  expect(w.view().ticket?.actions[0]?.action).toBe("approve"); // its own #10 still waits
});

it("an answer that comes after the switch is its own repo's, on neither page of the other", async () => {
  const w = await open();
  const yes = hold(async () => {
    throw new Refused(409, "GitHub is down");
  });
  Object.assign(own, { approve: yes.ask });
  await w.does("approve");
  await w.pick(SECOND);
  const before = JSON.stringify(w.view().ticket);
  yes.go();
  await wait(1_500);
  expect(w.view().notice).toBeNull();
  expect(JSON.stringify(w.view().ticket)).toBe(before);
  expect(second.writes).toEqual([]);
  await w.pick(DEMO);
  expect(w.view().notice?.text).toContain("Couldn't approve #10");
});

it("a slow board isn't drawn over the other repo's", async () => {
  const w = await open();
  const slow = hold(() => SmallEngine.prototype.board.call(own));
  Object.assign(own, { board: slow.ask });
  await wait(1_000); // it has asked, and waits
  await w.pick(SECOND);
  slow.go();
  await wait(100);
  expect(w.shown()).toBe(SECOND);
});

it("A and S do nothing for the first second after a switch, as the ticket under them is another's", async () => {
  const w = await open();
  await w.press({ do: "listRepos" }, { do: "showRepo", repo: SECOND });
  await wait(100);
  await w.key("a");
  await w.key("s");
  expect(second.writes).toEqual([]);
  await wait(1_500);
  await w.key("a");
  expect([own.writes, second.writes]).toEqual([[], ["approve #10"]]);
  await w.pick(DEMO);
  await w.pick(SECOND);
  await w.press({ do: "select", ticket: `${SECOND}#11` });
  await w.press({ do: "listRepos" }, { do: "showRepo", repo: DEMO });
  await w.key("a");
  expect(own.writes).toEqual([]); // one that was on show before, too
});

it("A is held for a second from its first board on too, when that comes long after the switch", async () => {
  const w = await open();
  const slow = hold(() => SmallEngine.prototype.board.call(second));
  Object.assign(second, { board: slow.ask });
  await w.press({ do: "listRepos" }, { do: "showRepo", repo: SECOND });
  await wait(3_000);
  slow.go();
  await wait(100);
  expect(w.shown()).toBe(SECOND);
  await w.key("a");
  expect(second.writes).toEqual([]);
  await wait(1_500);
  await w.key("a");
  expect(second.writes).toEqual(["approve #10"]);
});

it("the cloud's switch says why it can't be used for another repo", async () => {
  const w = await open();
  const why = "the cloud is for iStack's own repo alone";
  Object.assign(second, { getCloud: async () => ({ cloud: "off", why }) });
  Object.assign(own, { getCloud: async () => ({ cloud: "off" }) });
  await w.pick(SECOND);
  const cloud = () => w.view().settings.toggles.find(({ id }) => id === "cloud");
  expect(cloud()).toMatchObject({
    on: false,
    disabled: true,
    hint: expect.stringMatching(/for iStack's own repo alone/),
  });
  await w.pick(DEMO);
  expect(cloud()?.disabled).toBe(false);
});

it("what is typed, chosen and open stays with its repo, on disk too", async () => {
  const w = await open();
  await w.press({ do: "select", ticket: `${DEMO}#11` }, { do: "panel", panel: "settings" });
  await w.press({ do: "type", text: "Half a wish" });
  await w.pick(SECOND);
  expect(w.view()).toMatchObject({ bar: { text: "" }, panel: null, ticket: { number: "#10" } });
  await w.press({ do: "type", text: "Something else" });
  expect([own.unsentWords, second.unsentWords]).toEqual(["Half a wish", "Something else"]);
  await w.pick(DEMO);
  expect(w.view()).toMatchObject({
    ...{ bar: { text: "Half a wish" }, panel: "settings", ticket: { number: "#11" } },
  });
});

it("what Alfred is asked goes to the repo on show, and the header says so after a switch", async () => {
  const w = await open();
  second.replies = [{ drafts: [draft("Dark mode")] }];
  await w.pick(SECOND);
  await w.press({ do: "type", text: "Add a dark mode" }, { do: "send" });
  expect(w.view().alfred.about).toBe(`About ${SECOND}`);
  await w.pick(DEMO);
  await wait(2_000);
  expect(w.view()).toMatchObject({ alfred: { phase: "idle" }, panel: null });
  expect(w.view().repos?.elsewhere?.alfred).toBe("Alfred is busy in second");
  await second.step();
  await wait(2_000);
  expect(w.view().repos?.elsewhere).toEqual({
    ...{ alfred: "Alfred waits in second", count: null },
  });
  expect(w.view().alfred.drafts).toEqual([]);
  expect(own.calls.filter(({ body }) => body)).toEqual([]);
  await w.pick(SECOND);
  expect(w.view()).toMatchObject({ panel: "alfred", alfred: { canFile: true } });
});

it("the header follows what waits in the other one by itself", async () => {
  const w = await open();
  expect(w.view().repos?.elsewhere).toBeNull();
  there = { waiting: 2, wrong: "it is empty" };
  await wait(2_500);
  expect(w.view().repos?.elsewhere?.count).toBe("2 wait, trouble elsewhere");
});

/** The engine refuses all that is asked about the second one. */
const refuseSecond = (why: string) =>
  Object.assign(second, {
    alfred: async () => {
      throw new Refused(409, why);
    },
  });

it("settings that can't be read any more are said in the header and on the other's row, which can't be picked", async () => {
  const w = await open();
  problem = "line 2 of the settings file turns its repo neither on nor off";
  refuseSecond(`${problem}, so nothing new starts on ${SECOND}`);
  await wait(2_500);
  expect(w.view().repos?.elsewhere?.count).toBe("Trouble elsewhere");
  const row = w.view().repos?.rows.find((one) => one.repo === SECOND);
  expect(row).toMatchObject({ wrong: problem, canPick: false });
});

it("one repo whose Alfred can't be asked hides nothing of a third", async () => {
  more = [row("octo/third", { waiting: 0 })];
  const w = await open();
  refuseSecond(`iStack is off for ${SECOND}`);
  more = [row("octo/third", { waiting: 2 })];
  await wait(2_500);
  expect(w.view().repos?.elsewhere?.count).toBe("2 wait elsewhere");
  const third = w.view().repos?.rows.find((one) => one.repo === "octo/third");
  expect(third?.says).toBe("2 wait for you");
});

it("opens on the repo that was on show, and keeps only what the user picks", async () => {
  kept = SECOND;
  const w = await open();
  expect(w.shown()).toBe(SECOND);
  await w.pick(DEMO);
  expect(kept).toBe("");
  await w.pick(SECOND);
  expect(kept).toBe(SECOND);
});

it.each([
  [409, `iStack is off for ${SECOND}: the line repo.${SECOND}=on in the settings file turns it on`],
  [409, "line 2 of the settings file names no GitHub repo, so nothing new starts on octo/second"],
  [400, `this engine works on ${DEMO}, not ${SECOND}`],
])(
  "opens on iStack's own and says why when the engine won't have the other (%i: %s)",
  async (status, why) => {
    kept = SECOND;
    Object.assign(second, {
      board: async () => {
        throw new Refused(status, why);
      },
    });
    const w = await open();
    expect(w.view().repo).toBe(DEMO);
    expect(w.view().notice?.text).toBe(`${SECOND} isn't on show, because ${why}.`);
    expect(kept).toBe(SECOND); // so it is on show again once it is back on
    await w.press({ do: "notice" });
    expect(w.view().notice).toBeNull();
    // Turned on again, it can be picked, and A is held as after any other switch.
    Object.assign(second, { board: () => SmallEngine.prototype.board.call(second) });
    await w.pick(SECOND);
    expect(w.shown()).toBe(SECOND);
  },
);

it("says what is wrong with the settings when that is why the engine doesn't know the repo", async () => {
  kept = SECOND;
  problem = "line 2 of the settings file turns its repo neither on nor off";
  Object.assign(second, {
    board: async () => {
      throw new Refused(400, `this engine works on ${DEMO}, not ${SECOND}`);
    },
  });
  const w = await open();
  expect(w.view().notice?.text).toBe(`${SECOND} isn't on show, because ${problem}.`);
});

it("an engine that doesn't answer takes no repo off show", async () => {
  const w = await open();
  await w.pick(SECOND);
  const gone = async () => {
    throw new Error("fetch failed");
  };
  Object.assign(second, { board: gone });
  await wait(3_000);
  expect(w.view().repo).toBe(SECOND);
  expect(w.view().status?.text).toContain("Can't reach the engine");
});

it("GitHub is checked for iStack's own while another is on show, as only the window does that", async () => {
  const w = await open();
  let [mine, others] = [0, 0];
  Object.assign(own, { sync: async () => void mine++ });
  Object.assign(second, { sync: async () => void others++ });
  await w.pick(SECOND);
  await w.pick(DEMO);
  [mine, others] = [0, 0];
  await w.pick(SECOND);
  await wait(125_000);
  expect(mine).toBe(1);
  await w.pick(DEMO);
  others = 0;
  await wait(125_000);
  expect(others).toBe(0); // the engine does it for the others
});

it("a setting of the user's own is the same in both, a name half typed too", async () => {
  const w = await open();
  await w.press({ do: "panel", panel: "settings" }, { do: "typeName", text: "Ada" });
  await w.pick(SECOND);
  await w.press({ do: "panel", panel: "settings" });
  const { names, of } = w.view().settings;
  expect(names.text).toBe("Ada");
  expect(of).toContain("all your repos");
});

it("a switch saved for all while the user moves on shows in the other as well", async () => {
  const w = await open();
  const saved = { auto_merge: "on", held: null } as const;
  const save = hold(async () => saved);
  Object.assign(own, { setAutoMerge: save.ask });
  await w.press({ do: "toggle", id: "auto_merge" });
  await w.pick(SECOND);
  Object.assign(second, { getAutoMerge: async () => saved });
  save.go();
  await wait(100);
  expect(w.view().settings.toggles.find(({ id }) => id === "auto_merge")?.on).toBe(true);
});

it("Escape closes the list before anything else, and gives the keyboard back to the name", async () => {
  const w = await open();
  await w.press({ do: "panel", panel: "settings" }, { do: "listRepos" });
  expect(w.has("repo-pick")).toBe(true);
  await w.key("Escape");
  expect(w.view()).toMatchObject({ panel: "settings", repos: { open: false } });
  expect(w.has('"repo"')).toBe(true);
  await w.key("Escape");
  expect(w.view().panel).toBeNull();
});
