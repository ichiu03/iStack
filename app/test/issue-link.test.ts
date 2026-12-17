import { describe, expect, it } from "vitest";
import { isIssueUrl } from "../src/issue-link.ts";

const ISSUE = "https://github.com/owner/repo/issues/12";

describe("isIssueUrl", () => {
  it("accepts a GitHub issue's URL, exactly", () => {
    expect(isIssueUrl(ISSUE)).toBe(true);
    expect(isIssueUrl("https://github.com/some-owner/my.repo_name/issues/1")).toBe(true);
  });

  it.each([
    ["a user in front of the host", "https://user@github.com/owner/repo/issues/12"],
    ["an @ in the path", "https://github.com/owner@evil.com/repo/issues/12"],
    ["a host that only starts with github.com", "https://github.com.evil.com/owner/repo/issues/12"],
    ["a port", "https://github.com:8443/owner/repo/issues/12"],
    ["a trailing newline", `${ISSUE}\n`],
    ["a second URL after a newline", `${ISSUE}\nhttps://evil.com/`],
    ["a second URL after a space", `${ISSUE} https://evil.com/`],
    ["a trailing space", `${ISSUE} `],
    ["a query", `${ISSUE}?x=1`],
    ["a fragment", `${ISSUE}#comment`],
    ["an encoded slash", "https://github.com/owner%2frepo/issues/12"],
    ["http", "http://github.com/owner/repo/issues/12"],
    ["file", "file:///etc/passwd"],
    ["javascript", "javascript:alert(1)"],
    ["a dot-dot segment", "https://github.com/owner/../repo/issues/12"],
    ["a dot-dot repo", "https://github.com/owner/../issues/12"],
    ["a dot repo", "https://github.com/owner/./issues/12"],
    ["non-ASCII digits", "https://github.com/owner/repo/issues/١٢"],
    ["fullwidth digits", "https://github.com/owner/repo/issues/１２"],
    ["issue 0", "https://github.com/owner/repo/issues/0"],
    ["a pull request", "https://github.com/owner/repo/pull/12"],
    ["upper-case scheme or host", "HTTPS://GITHUB.COM/owner/repo/issues/12"],
    ["a trailing slash", `${ISSUE}/`],
    ["an empty string", ""],
  ])("refuses %s", (_why, url) => {
    expect(isIssueUrl(url)).toBe(false);
  });
});
