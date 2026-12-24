// The repository the window says it works on: when it shows, what it says, and the one page it opens.
import { describe, expect, it } from "vitest";
import { type Board, LOOKS } from "../../engine/src/api.ts";
import { drawView, words } from "../../test-support/markup.ts";
import { isRepoPage } from "../src/evidence-links.ts";
import { firstState, type State } from "../src/window/core-state.ts";
import { buildView } from "../src/window/core-view.ts";
import { IDS } from "../src/window/view.ts";

const REPO = "some-owner/my.repo_name";
const PAGE = `https://github.com/${REPO}`;

const ALFRED = {
  bar: {
    text: "",
    placeholder: "",
    busy: false,
    canSend: false,
    dictate: { label: "", hint: null },
  },
  alfred: { phase: "idle", status: null },
} as never;

describe.each(LOOKS)("in %s", (look) => {
  const drawn = (more: Partial<State>) =>
    drawView(buildView({ ...firstState(), look, ...more }, ALFRED, 0));
  const board = {
    ...{ repo: REPO, tickets: [], waiting: [], ready: [], shipped: 0, choices: [] },
    reviews: { state: "on", why: null },
  } as unknown as Board;

  it("nothing is shown before the board has been read, not even a guess", () => {
    for (const status of [firstState().status, null, { state: "lost" as const, text: "Gone" }]) {
      const page = drawn({ status });
      expect(page.by(IDS.window)).toHaveLength(1);
      expect(page.by(IDS.repo)).toEqual([]);
    }
  });

  it("the full name is shown, to press for its page, also when the engine is lost since", () => {
    for (const status of [null, { state: "lost" as const, text: "Can't reach the engine" }]) {
      const page = drawn({ status, board });
      const [name, ...others] = page.by(IDS.repo);
      if (!name) throw new Error("no name");
      expect(others).toEqual([]);
      expect(words(name)).toBe(REPO);
      expect(name.props.title).toContain(REPO);
      expect(name.props["aria-label"]).toContain(REPO);
      expect(page.press(name)).toEqual([{ do: "openRepo" }]);
    }
  });
});

describe("the repository's page", () => {
  it("may open, exactly", () => {
    expect(isRepoPage(PAGE, REPO)).toBe(true);
  });

  it.each([
    ["another repo", "https://github.com/some-owner/other"],
    ["another owner", "https://github.com/other/my.repo_name"],
    ["a longer name", `${PAGE}2`],
    ["its owner", "https://github.com/some-owner"],
    ["GitHub itself", "https://github.com/"],
    ["a page under it", `${PAGE}/settings`],
    ["a trailing slash", `${PAGE}/`],
    ["a query", `${PAGE}?tab=x`],
    ["a fragment", `${PAGE}#readme`],
    ["a trailing newline", `${PAGE}\n`],
    ["a second URL after a newline", `${PAGE}\nhttps://evil.example/`],
    ["other letter case", PAGE.toUpperCase()],
    ["http", PAGE.replace("https", "http")],
    ["another host", `https://github.com.evil.example/${REPO}`],
    ["a user in front of the host", `https://user@github.com/${REPO}`],
    ["a port", `https://github.com:8443/${REPO}`],
    ["javascript", `javascript:alert(1)//${PAGE}`],
    ["nothing", ""],
  ])("refuses %s", (_what, url) => {
    expect(isRepoPage(url, REPO)).toBe(false);
  });

  it.each(["", "owner", "owner/..", "owner/.", "a/b/c", "owner/x?y", "evil.example/a", "a/b\n"])(
    "never opens for a repo that isn't owner/name (%j)",
    (repo) => {
      expect(isRepoPage(`https://github.com/${repo}`, repo)).toBe(false);
    },
  );
});
