// What the header says of the repos: nothing new with one, and with more which one is on show, what waits in
// the others and what is wrong there, in words, in every look.
import { describe, expect, it } from "vitest";
import { LOOKS, type Look, type RepoView } from "../../engine/src/api.ts";
import { lookViews } from "../../test-support/look-views.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { type AlfredThere, type Repos, repoSwitch, withRepos } from "../src/window/core-repos.ts";
import { IDS, type View } from "../src/window/view.ts";

/** A look's window with a ticket that waits. */
function viewOf(look: Look): View {
  const { waiting } = lookViews(look);
  if (!waiting) throw new Error("no such view");
  return waiting;
}

const DEMO = "octo/demo";
const SECOND = "octo/second";
const repo = (name: string, more: Partial<RepoView> = {}): RepoView => ({
  ...{ repo: name, own: name === DEMO, on: true, waiting: 0, running: 0, wrong: null, ...more },
});
const repos = (all: RepoView[], more: Partial<Repos> = {}): Repos => ({
  ...{ read: { repos: all, problem: null }, shown: DEMO, alfred: new Map(), open: false, ...more },
});
const there = (what: AlfredThere) => new Map([[SECOND, what]]);

describe("with one repo", () => {
  it("there is nothing to pick from, one that is off or gone included", () => {
    expect(repoSwitch(repos([]))).toBeNull();
    expect(repoSwitch(repos([repo(DEMO)]))).toBeNull();
    expect(repoSwitch(repos([repo(DEMO), repo(SECOND, { on: false, waiting: 2 })]))).toBeNull();
  });

  it.each(LOOKS)("the view of the %s look is the very same", (look) => {
    const view = { ...viewOf(look), repo: DEMO };
    expect(withRepos(view, repos([repo(DEMO, { waiting: 3 })]))).toBe(view);
  });
});

describe("what goes on elsewhere", () => {
  it.each<[string, Partial<RepoView>, AlfredThere, object | null]>([
    ["nothing", {}, null, null],
    ["agents at work alone", { running: 2 }, null, null],
    ["one that waits", { waiting: 1 }, null, { alfred: null, count: "1 waits elsewhere" }],
    ["more", { waiting: 3 }, null, { alfred: null, count: "3 wait elsewhere" }],
    ["trouble", { wrong: "it is empty" }, null, { alfred: null, count: "Trouble elsewhere" }],
    [
      "both",
      { waiting: 2, wrong: "it is empty" },
      null,
      { alfred: null, count: "2 wait, trouble elsewhere" },
    ],
    ["Alfred at work", {}, "busy", { alfred: "Alfred is busy in second", count: null }],
    [
      "Alfred's question",
      { waiting: 1 },
      "waits",
      { alfred: "Alfred waits in second", count: "1 waits elsewhere" },
    ],
  ])("is said for %s", (_what, more, alfred, says) => {
    // What waits in the one on show is on its board, never "elsewhere".
    const all = [repo(DEMO, { waiting: 9, wrong: "no" }), repo(SECOND, more)];
    expect(repoSwitch(repos(all, { alfred: there(alfred) }))?.elsewhere).toEqual(says);
  });
});

it("Alfred waiting in one is said before Alfred at work in another", () => {
  const all = [repo(DEMO), repo("octo/first"), repo(SECOND)];
  const alfred = new Map<string, AlfredThere>([
    ["octo/first", "busy"],
    [SECOND, "waits"],
  ]);
  expect(repoSwitch(repos(all, { alfred }))?.elsewhere?.alfred).toBe("Alfred waits in second");
});

it("each row says what waits there, how many agents work there, and what is wrong", () => {
  const second = repo(SECOND, { waiting: 2, running: 1, wrong: "GitHub refuses it" });
  const rows = repoSwitch(repos([repo(DEMO), second], { alfred: there("busy") }))?.rows;
  expect(rows).toEqual([
    {
      ...{ repo: DEMO, shown: true, says: "Nothing waits for you" },
      ...{ wrong: null, canPick: true },
    },
    {
      ...{ repo: SECOND, shown: false, wrong: "GitHub refuses it", canPick: true },
      says: "2 wait for you, Alfred is at work, 1 agent at work",
    },
  ]);
});

it.each<[number, AlfredThere, string]>([
  [0, "waits", "Alfred waits for you"],
  [1, "waits", "1 waits for you, Alfred waits for you"],
  [0, "busy", "Nothing waits for you, Alfred is at work"],
])("a row with %i waiting and Alfred at %s says so", (waiting, alfred, says) => {
  const all = [repo(DEMO), repo(SECOND, { waiting })];
  expect(repoSwitch(repos(all, { alfred: there(alfred) }))?.rows[1]?.says).toBe(says);
});

it("while the settings can't be read, another repo says so and can't be picked", () => {
  const read = { repos: [repo(DEMO), repo(SECOND)], problem: "line 2 names no repo" };
  expect(repoSwitch(repos([], { read }))?.elsewhere?.count).toBe("Trouble elsewhere");
  const rows = repoSwitch(repos([], { read }))?.rows.map(({ wrong, canPick }) => [wrong, canPick]);
  expect(rows).toEqual([
    [null, true],
    ["line 2 names no repo", false],
  ]);
});

describe.each(LOOKS)("in the %s look", (look) => {
  const all = [repo(DEMO), repo(SECOND, { waiting: 2, wrong: "it is empty" })];
  const drawn = (
    more: Partial<Repos> = {},
    panel: "settings" | "results" | "alfred" | null = null,
  ) => drawView(withRepos({ ...viewOf(look), repo: DEMO, panel }, repos(all, more)));

  it("the name says what waits elsewhere, on the page and to a screen reader, and opens the list", () => {
    const page = drawn();
    const [name] = page.by(IDS.repo);
    if (!name) throw new Error("no name");
    expect(words(name)).toBe(`${DEMO}2 wait, trouble elsewhere`);
    expect(name.props).toMatchObject({
      "aria-label": `${DEMO}, choose a repo. 2 wait, trouble elsewhere`,
      "aria-expanded": "false",
    });
    expect(page.press(name)).toEqual([{ do: "listRepos" }]);
    expect(page.by(IDS.repoList)).toEqual([]);
  });

  it("the open list has a button for each repo, and one that opens the shown one on GitHub", () => {
    const page = drawn({ open: true });
    expect(page.by(IDS.repo)[0]?.props["aria-expanded"]).toBe("true");
    const picks = page.by(IDS.repoPick);
    expect(picks.map((one) => [one.props["data-id"], one.props["aria-current"]])).toEqual([
      [DEMO, "true"],
      [SECOND, null],
    ]);
    expect(words(picks[1] ?? "")).toBe(`${SECOND}2 wait for youSomething is wrong: it is empty`);
    expect(page.press(picks[1])).toEqual([{ do: "showRepo", repo: SECOND }]);
    const [open] = page.by(IDS.repoOpen);
    expect(words(open ?? "")).toBe(`Open ${DEMO} on GitHub`);
    expect(page.press(open)).toEqual([{ do: "openRepo" }]);
  });

  it.each([
    ["settings", "These hold for all your repos. Only autopilot"],
    ["results", "The numbers are for all your repos."],
    ["alfred", `About ${DEMO}`],
  ] as const)("the %s panel says which repo it is about", (panel, says) => {
    expect(drawn({}, panel).by(IDS.repoOf).map(words).join()).toContain(says);
    const alone = drawView({ ...viewOf(look), repo: DEMO, panel });
    expect(alone.by(IDS.repoOf)).toEqual([]);
  });
});
