// Every request to the engine says which repo it is about, from one place, and what is kept on disk and what
// may open are apart for each repo.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Board, CatchUp } from "../../engine/src/api.ts";
import * as engine from "../src/engine-client.ts";
import { keptPath, shownPath } from "../src/kept.ts";
import { Reach } from "../src/reach.ts";
import { aboutRepo, OWN, whichOf } from "../src/which.ts";

const SECOND = "octo/second";
const AT = "http://127.0.0.1:4517";

afterEach(() => vi.unstubAllGlobals());

describe("a request to the engine", () => {
  // Every one there is, one that is added later too; `ensureEngine` starts the engine and asks about none.
  const all = Object.entries(engine).filter(
    ([name, one]) => typeof one === "function" && name !== "ensureEngine",
  ) as [string, (url: string, ...more: unknown[]) => Promise<unknown>][];

  /** The addresses that `ask` goes to. */
  async function asked(ask: (typeof all)[number][1], url: string): Promise<string[]> {
    const to: string[] = [];
    vi.stubGlobal("fetch", async (address: string) => {
      to.push(String(address));
      return new Response("{}");
    });
    // What each needs to make an address: a ticket, or a name that is one of a set. It throws for another's.
    const key = { repo: SECOND, number: 7 };
    for (const said of [key, "conductorStop", "alfredSend", "draftFile", "seen"])
      await (async () => ask(url, said, key, {}))().catch(() => {});
    return to;
  }

  it.each(all)("%s names the repo it is about, and none for iStack's own", async (_name, ask) => {
    const other = await asked(ask, aboutRepo(AT, SECOND));
    expect(other.length).toBeGreaterThan(0);
    for (const one of other) expect(new URL(one).searchParams.getAll("repo")).toEqual([SECOND]);
    const own = await asked(ask, aboutRepo(AT, OWN));
    expect(own.length).toBeGreaterThan(0);
  });

  it("is as it always was for iStack's own", async () => {
    expect(await asked((url) => engine.getBoard(url), aboutRepo(AT, OWN))).toEqual(
      Array(5).fill(`${AT}/conductor/board`),
    );
  });

  it("is refused when the window doesn't say which repo, or says what is no repo's name", () => {
    expect([OWN, SECOND, "a_b/c.d-e"].map(whichOf)).toEqual([OWN, SECOND, "a_b/c.d-e"]);
    for (const said of [undefined, null, 7, "", "octo", "../x", "octo/..", "octo/a b", "a/b/c"])
      expect(() => whichOf(said), String(said)).toThrow("which repo");
  });
});

it("keeps what isn't sent, and the last ticket, apart for each repo, and iStack's own where it was", () => {
  const env = { ISTACK_SETTINGS: "/home/me/.istack/settings" };
  expect(keptPath(env, "unsent-words", OWN)).toBe("/home/me/.istack/unsent-words");
  expect(keptPath(env, "last-ticket", OWN)).toBe("/home/me/.istack/last-ticket");
  // In the folder that no agent may read (engine/src/kept-places.ts), as they name another repo.
  expect(keptPath(env, "unsent-words", "Octo/Second")).toBe(
    "/home/me/.istack/calls/octo/second/unsent-words",
  );
  expect(shownPath(env)).toBe("/home/me/.istack/calls/shown.repo");
});

describe("what may open", () => {
  const board = (repo: string, pr: number) =>
    ({
      repo,
      tickets: [{ repo, number: 5, pr, run: null, last_try: { log: `/logs/${repo}` } }],
      ...{ waiting: [], ready: [], shipped: 0, choices: [] },
    }) as unknown as Board;
  const page = (repo: string, path = "") => `https://github.com/${repo}${path}`;

  it("is the pages of the two repos, each pull request in the repo that has it", () => {
    const reach = new Reach();
    expect(reach.opens(page("octo/demo"))).toBe(false);
    reach.board(OWN, board("octo/demo", 105));
    reach.board(SECOND, board(SECOND, 106));
    const opens = [
      ...[page("octo/demo"), page("octo/demo", "/issues/5"), page("octo/demo", "/pull/105")],
      ...[page(SECOND), page(SECOND, "/issues/5"), page(SECOND, "/pull/106")],
    ];
    expect(opens.filter((url) => !reach.opens(url))).toEqual([]);
    const shut = [
      ...[page("octo/demo", "/pull/106"), page(SECOND, "/pull/105")],
      ...[page("octo/other"), page("octo/other", "/issues/5"), page("octo/demo2", "/issues/5")],
      ...[page("octo/demo", "/settings"), "https://evil.example/octo/demo/issues/5"],
    ];
    expect(shut.filter((url) => reach.opens(url))).toEqual([]);
  });

  it("is a pull request of either's report, and one repo's next board takes none of the other's", () => {
    const reach = new Reach();
    const none = { waiting: [], shipped: [], ready: [], stuck: [], sent_back: [], working: [] };
    const report = { ...none, merged: [{ pr: 9 }] } as unknown as CatchUp;
    reach.board(OWN, board("octo/demo", 105));
    reach.board(SECOND, board(SECOND, 106));
    reach.report(SECOND, report);
    reach.board(OWN, board("octo/demo", 107));
    expect(reach.opens(page("octo/demo", "/pull/105"))).toBe(false);
    expect(reach.opens(page(SECOND, "/pull/106"))).toBe(true);
    expect(["octo/demo", SECOND].map((repo) => reach.opens(page(repo, "/pull/9")))).toEqual([
      false,
      true,
    ]);
    expect(reach.logs).toEqual(
      new Map([
        ["octo/demo#5", "/logs/octo/demo"],
        [`${SECOND}#5`, `/logs/${SECOND}`],
      ]),
    );
  });
});
