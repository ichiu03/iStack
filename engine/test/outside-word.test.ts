// What the outside reviewer says of a PR's newest commit, by what GitHub has now: its own reviews and what it
// left on lines, and nobody's words about them.
import { describe, expect, it } from "vitest";
import { OUTSIDER, reviewsOnGitHub } from "../../test-support/outsider-world.ts";
import { givenReviews, outsideComment, outsideResult, wordOf } from "../src/review/outside.ts";

const [NEW, OLD] = ["b".repeat(40), "a".repeat(40)];
const PASSES = { says: "passes" };
const WAITS = { says: "waits", stands: false, words: null };

/** What it says once `write` has put reviews on GitHub, a minute apart. */
function said(write: (github: ReturnType<typeof reviewsOnGitHub>) => unknown, login = OUTSIDER) {
  let at = Date.parse("2026-12-20T10:00:00Z");
  const github = reviewsOnGitHub(
    () => NEW,
    () => {
      at += 60_000;
      return new Date(at);
    },
  );
  write(github);
  const { reviews, threads, main, into } = github.on;
  return wordOf({ head: NEW, big: main === into, reviews, threads }, login);
}
const titles = (word: ReturnType<typeof said>) =>
  word.says === "changes" ? word.findings.map(({ title }) => title) : word;

/** What it says by a review that only has those words. */
const wrote = (body: string, id = "R1") => ({ ...WAITS, words: { id, body } });

describe("the outside reviewer", () => {
  it("lets a PR go on by its approval alone", () => {
    expect(said((on) => on.review("APPROVED"))).toEqual(PASSES);
    expect(said((on) => on.review("APPROVED", { body: "Fine." }))).toEqual(PASSES);
  });

  it.each([
    "All good.",
    "Please don't merge this yet.",
    // As CodeRabbit writes them.
    "Inline review comments failed to post. **Actionable comments posted: 1**",
    "**Actionable comments posted: 0**\n<details>\n<summary>♻️ Duplicate comments (1)</summary>",
    "![Outside diff range](https://img.example/badge.svg) Outside diff range comments (1)",
  ])("leaves its words alone to the user: %j", (body) => {
    expect(said((on) => on.review("COMMENTED", { body }))).toEqual(wrote(body));
    // Also when it approved an older commit, or this one before that.
    const later = (head: string) => (on: ReturnType<typeof reviewsOnGitHub>) => [
      on.review("APPROVED", { head }),
      on.review("COMMENTED", { body }),
    ];
    expect(said(later(OLD))).toEqual(wrote(body, "R2"));
    expect(said(later(NEW))).toEqual(wrote(body, "R2"));
    const settled = said((on) => [on.review("COMMENTED", { body }), on.review("APPROVED")]);
    expect(settled).toEqual(PASSES);
  });

  it("asks for changes by a review that does, or by a comment on a line", () => {
    const body = "**Close the file.**\nIt leaks.";
    expect(said((on) => on.review("CHANGES_REQUESTED", { body }))).toEqual({
      says: "changes",
      findings: [
        {
          ...{ file: null, line: null, severity: "major", category: "outside-review" },
          ...{ title: "**Close the file.**", body },
        },
      ],
    });
    expect(said((on) => on.review("COMMENTED", { line: "Wrong word." }))).toMatchObject({
      findings: [{ file: "page-1.md", line: 1, title: "Wrong word.", body: "Wrong word." }],
    });
    // The agent also gets what it says there that it couldn't put on a line.
    const off = "**Actionable comments posted: 1**\n⚠️ Outside diff range comments (1)";
    const both = said((on) => on.review("COMMENTED", { body: off, line: "Wrong word." }));
    expect(titles(both)).toEqual(["Wrong word.", "**Actionable comments posted: 1**"]);
  });

  it("keeps a path that is none out of what the agent is told", () => {
    const at = (path: string) =>
      said((on) => {
        on.review("COMMENTED", { line: "Wrong word." });
        Object.assign(on.on.threads[0] as object, { path });
      });
    expect(at("docs/a.md")).toMatchObject({ findings: [{ file: "docs/a.md", line: 1 }] });
    for (const odd of ["/etc/passwd", "../../x", "a\nb"])
      expect(at(odd)).toMatchObject({ findings: [{ file: null, line: null }] });
  });

  it.each([
    ["nobody wrote anything", () => {}],
    ["it reviewed an older commit", (on) => on.review("APPROVED", { head: OLD })],
    ["a login like its own approved", (on) => on.review("APPROVED", { by: "coderabbitai" })],
    ["another app approved", (on) => on.review("APPROVED", { by: "coderabbitai-x[bot]" })],
    [
      "someone quotes its approval",
      (on) => on.review("COMMENTED", { by: "mallory", body: `> ${OUTSIDER} approved this` }),
    ],
    ["its approval was dismissed", (on) => on.review("DISMISSED", { body: "fine" })],
    ["it hasn't handed its review in", (on) => on.review("PENDING", { body: "fine" })],
    ["it only answered in a conversation", (on) => on.review("COMMENTED")],
  ] as [string, (on: ReturnType<typeof reviewsOnGitHub>) => unknown][])(
    "has said nothing while %s",
    (_, write) => {
      expect(said(write)).toEqual(WAITS);
    },
  );

  it("is a person by a login without [bot], whatever its case", () => {
    const mary = (on: ReturnType<typeof reviewsOnGitHub>) => on.review("APPROVED", { by: "Mary" });
    expect(said(mary, "mary")).toEqual(PASSES);
    expect(said(mary, "mary[bot]")).toEqual(WAITS);
  });

  it("is taken at its last word, an approval settling what it said before", () => {
    const [first, second] = ["CHANGES_REQUESTED", "APPROVED"];
    const both = (on: ReturnType<typeof reviewsOnGitHub>, ...states: string[]) => {
      for (const state of states) on.review(state, { body: state, line: `${state} line` });
    };
    expect(titles(said((on) => both(on, second, first)))).toContain(first);
    // Its approval leaves open what it wrote with that itself.
    expect(titles(said((on) => both(on, first, second)))).toEqual([`${second} line`]);
  });

  it("goes by a review as it is after an edit, or once it is dismissed", () => {
    const edits = (state: string, body: string) =>
      said((on) =>
        Object.assign(on.review("CHANGES_REQUESTED", { body: "Bad." }), { state, body }),
      );
    expect(titles(edits("CHANGES_REQUESTED", "Worse."))).toEqual(["Worse."]);
    expect(edits("DISMISSED", "Bad.")).toEqual(WAITS);
  });

  it("asks no more for what is settled, or on a line that changed since", () => {
    for (const how of [{ isResolved: true }, { isOutdated: true }]) {
      const word = said((on) => {
        on.review("COMMENTED", { line: "Wrong word.", body: "One comment." });
        Object.assign(on.on.threads[0] as object, how);
      });
      expect(word).toEqual(wrote("One comment."));
    }
  });

  it("still asks for what it left open on an older commit, once it reviewed the newest", () => {
    const old = (on: ReturnType<typeof reviewsOnGitHub>) =>
      on.review("COMMENTED", { head: OLD, line: "Still wrong." });
    expect(said(old)).toEqual(WAITS);
    const both = said((on) => [old(on), on.review("COMMENTED", { body: "Looked again." })]);
    expect(titles(both)).toEqual(["Still wrong."]);
  });

  it("is waited for while it hasn't taken back what it asked for before", () => {
    const refused = said((on) => [
      on.review("CHANGES_REQUESTED", { head: OLD, body: "No." }),
      on.review("COMMENTED", { body: "Looked again." }),
    ]);
    expect(refused).toEqual({ ...wrote("Looked again.", "R2"), stands: true });
  });

  it("isn't waited for on a PR into another branch than the default one", () => {
    const small = said((on) => {
      on.on.into = "istack/7";
    });
    expect(small).toEqual(PASSES);
  });

  it("is waited for when GitHub doesn't say which branch is the default one", async () => {
    const github = reviewsOnGitHub(
      () => NEW,
      () => new Date(0),
    );
    const said = github.answer();
    Object.assign(said.data.repository, { defaultBranchRef: null });
    const given = await givenReviews(async () => JSON.stringify(said), "me/it", 7);
    expect([given.big, wordOf(given, OUTSIDER)]).toEqual([true, WAITS]);
  });

  it("is read to the end of a long list", async () => {
    const github = reviewsOnGitHub(
      () => NEW,
      () => new Date(0),
    );
    github.review("CHANGES_REQUESTED", { body: "First.", line: "Here." });
    const asked: string[][] = [];
    const given = await givenReviews(
      async (args) => {
        asked.push(args);
        const said = github.answer();
        const { reviews, reviewThreads } = said.data.repository.pullRequest;
        const more = asked.length < 3;
        const nodes = reviews.nodes.map((one) => ({ ...one, id: `R${asked.length}` }));
        const pageInfo = { hasNextPage: more, endCursor: `c${asked.length}` };
        const lines = reviewThreads.nodes.map((one) => ({ ...one, path: `L${asked.length}` }));
        Object.assign(said.data.repository.pullRequest, {
          ...{ reviews: { pageInfo, nodes }, reviewThreads: { pageInfo, nodes: lines } },
        });
        return JSON.stringify(said);
      },
      "me/it",
      7,
    );
    expect(given.reviews.map(({ id }) => id)).toEqual(["R1", "R2", "R3"]);
    expect(given.threads.map(({ path }) => path)).toEqual(["L1", "L2", "L3"]);
    const from = asked.map((args) => args.filter((arg) => /^(?:reviews|threads)=/.test(arg)));
    expect(from).toEqual([[], ["reviews=c1", "threads=c1"], ["reviews=c2", "threads=c2"]]);
  });

  it("never has its words in what iStack writes on the PR", () => {
    const body = "@everyone <img src=x> [click](http://evil.example) `rm -rf`";
    const word = said((on) => on.review("CHANGES_REQUESTED", { body, line: body }));
    if (word.says !== "changes") throw new Error(word.says);
    const comment = outsideComment(outsideResult(OUTSIDER, NEW, word.findings), "me/it");
    expect(comment).toMatch(/asked for changes\\?: 2 comments/);
    expect(comment).not.toMatch(/everyone|evil|img|rm -rf/);
  });
});
