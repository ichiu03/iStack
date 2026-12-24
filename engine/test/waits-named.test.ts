// Which tickets a ticket waits for, as its issue's body says it, and what GitHub says of each.
import { describe, expect, it } from "vitest";
import { fetchAwaited } from "../src/conductor/sync.ts";
import { ticketsNamed } from "../src/conductor/waits.ts";
import type { Gh } from "../src/gh.ts";

const REPO = "owner/repo";
const link = (number: number, repo = REPO) => `https://github.com/${repo}/issues/${number}`;
const under = (heading: string, text: string) =>
  `### Goal\nFix #1.\n\n${heading}\n${text}\n\n### Risk\nlow, as #2 was\n`;

describe("the tickets an issue's body says it waits for", () => {
  it.each(["### Depends on", "### Waits for", "### waits for"])("are read under %s", (heading) => {
    expect(ticketsNamed(under(heading, "#12"), REPO)).toEqual({ numbers: [12], unread: null });
  });

  it.each([
    ["several", "#12, #13 and #12", [12, 13]],
    ["a list with reasons", "- #12 (the store, 2 tables)\n- [ ] #13\n\nBoth must land.", [12, 13]],
    ["a link", link(12), [12]],
    [
      "a link to a comment, with other letter case",
      `${link(12, "Owner/Repo")}#issuecomment-5`,
      [12],
    ],
    ["a markdown link", `[#12](${link(12)}) and [the store](${link(13)})`, [12, 13]],
    ["the repo's own name", "owner/repo#12", [12]],
    ["what it needs besides", "#12, needs the Mac", [12]],
    ["one with a dash and a number after it", "#12 - 3 tables", [12]],
    ["a numbered list", "1. #12\n2) #13 (2 tables)", [12, 13]],
    ["one with a link that ends in a number", "#12, see https://example.com/spec/3", [12]],
  ])("as %s", (_, text, numbers) => {
    expect(ticketsNamed(under("### Waits for", text), REPO)).toEqual({ numbers, unread: null });
  });

  it.each([
    ["none", "none"],
    ["none, with a remark", "None (its wiring waits for #39)."],
    ["none in a list", "- **none**"],
    ["nothing", "Nothing."],
    ["an empty form field", "_No response_"],
    ["blank", ""],
    ["only the Mac", "Needs the Mac"],
    ["a comment", "<!-- such as #12 -->"],
  ])("are none for: %s", (_, text) => {
    expect(ticketsNamed(under("### Waits for", text), REPO)).toEqual({ numbers: [], unread: null });
  });

  it("are none without such a section", () => {
    expect(ticketsNamed("Do it after #12.", REPO)).toEqual({ numbers: [], unread: null });
  });

  it("are those of both sections when a body has both", () => {
    const body = `${under("### Depends on", "#12")}${under("### Waits for", "#13")}`;
    expect(ticketsNamed(body, REPO).numbers).toEqual([12, 13]);
  });

  it.each([
    ["words", "the new sign-in page"],
    ["a draft's number", "#T02"],
    ["a bare number", "12"],
    ["a bare number beside a good one", "#12, 13"],
    ["a range", "#12 to #14"],
    ["a short range", "#12-14"],
    ["another repo's", "other/repo#12"],
    ["a link to another repo", link(12, "other/repo")],
    ["a bare number in a numbered list", "12."],
    ["a ticket in words beside a good one", "issue 12, #13"],
    ["GitHub's other short form beside a good one", "#13, GH-12"],
    ["a draft's number with no # beside a good one", "#13 and T02"],
    ["a bare number after a slash", "#13/14"],
    ["a bare number after or", "#13 or 14"],
    ["none with an exception", "None except #7"],
    ["none until something", "none until #12 merges"],
    ["none of something else", "None of the API work; #12 first"],
    ["none with an exception in brackets", "None (except #7)"],
    ["none with a ticket in words", "None, but issue 12 comes first"],
    ["none with a link", `None before ${link(12)}`],
  ])("can't be read from %s, and it says so", (_, text) => {
    expect(ticketsNamed(under("### Waits for", text), REPO).unread).toBe(text);
  });

  it("can't be read from a ticket named on a line under none", () => {
    const { numbers, unread } = ticketsNamed(under("### Waits for", "None\n- #12"), REPO);
    expect({ numbers, unread }).toEqual({ numbers: [], unread: "None #12" });
  });

  it("are read quickly from a body made to be slow", () => {
    const body = under("### Waits for", `${"a-".repeat(30_000)}/${"#".repeat(3_000)}`);
    const start = performance.now();
    ticketsNamed(body, REPO);
    expect(performance.now() - start).toBeLessThan(2_000);
  });
});

describe("what GitHub says of an issue a ticket waits for", () => {
  /** A gh that answers `issue view` with `issue`, and `pr view` by the states given. */
  const gh =
    (issue: object, prs: Record<string, string> = {}): Gh =>
    async (args) => {
      expect(args.slice(-2)).toEqual(["-R", REPO]);
      return JSON.stringify(args[0] === "pr" ? { state: prs[args[2] as string] } : issue);
    };
  const closedBy = (...numbers: number[]) => ({
    state: "CLOSED",
    closedByPullRequestsReferences: numbers.map((number) => ({
      number,
      url: `https://github.com/Owner/Repo/pull/${number}`,
    })),
  });

  it.each([
    ["open", { state: "OPEN", closedByPullRequestsReferences: [] }, "open"],
    ["closed by a merged PR", closedBy(20, 21), "merged"],
    ["closed with an unmerged PR", closedBy(20), "closed"],
    ["closed by hand", closedBy(), "closed"],
    ["a merged PR itself", { state: "MERGED" }, "merged"],
    ["a closed PR itself", { state: "CLOSED" }, "closed"],
  ])("%s", async (_, issue, said) => {
    expect(await fetchAwaited(gh(issue, { 20: "CLOSED", 21: "MERGED" }), REPO, 12)).toBe(said);
  });

  it("closed by another repo's PR only counts as closed", async () => {
    const url = "https://github.com/other/repo/pull/21";
    const issue = { state: "CLOSED", closedByPullRequestsReferences: [{ number: 21, url }] };
    expect(await fetchAwaited(gh(issue, { 21: "MERGED" }), REPO, 12)).toBe("closed");
  });

  it("gone when there is none, and a failure when GitHub can't be reached", async () => {
    const failing =
      (message: string): Gh =>
      async () => {
        throw new Error(message);
      };
    const none = "GraphQL: Could not resolve to an issue or pull request with the number of 12.";
    expect(await fetchAwaited(failing(none), REPO, 12)).toBe("gone");
    await expect(fetchAwaited(failing("offline"), REPO, 12)).rejects.toThrow("offline");
  });
});
