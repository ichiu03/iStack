import { describe, expect, it } from "vitest";
import type { Board, CatchUp } from "../../engine/src/api.ts";
import { isRepoLink, pullLinks, reportLinks } from "../src/evidence-links.ts";

const REPO = "owner/repo";
const SITE = `https://github.com/${REPO}`;
const SHA = "a".repeat(40);

describe("the links the window may open", () => {
  it.each([
    `${SITE}/pull/5`,
    `${SITE}/pull/5#issuecomment-41`,
    `${SITE}/issues/7`,
    `${SITE}/actions/runs/900`,
    `${SITE}/actions/runs/900/job/31`,
    `${SITE}/actions/runs/900/job/31#step:8:1`,
    `${SITE}/actions/runs/900/artifacts/77`,
    `${SITE}/blob/${SHA}/engine/test/a.test.ts`,
    `${SITE}/blob/${SHA}/odd%20name.test.ts`,
  ])("allows %s", (url) => {
    expect(isRepoLink(url, REPO)).toBe(true);
  });

  it.each([
    "https://github.com/other/repo/pull/5",
    `${SITE}/pull/5?x=1`,
    `${SITE}/pull/05`,
    `${SITE}/pull/5#evil`,
    `${SITE}/settings`,
    `${SITE}/blob/main/README.md`,
    `${SITE}/blob/${SHA}/../../other/repo/x`,
    `${SITE}/blob/${SHA}/a/./b`,
    `${SITE}/blob/${SHA}/%2e%2e/%2E%2e/other/repo/x`,
    `${SITE}/actions/runs/900\n${SITE}/issues/1`,
    `http://github.com/${REPO}/pull/5`,
    `https://github.com.evil.example/${REPO}/pull/5`,
    `https://user@github.com/${REPO}/pull/5`,
    `javascript:alert(1)//${SITE}/pull/5`,
  ])("refuses %s", (url) => {
    expect(isRepoLink(url, REPO)).toBe(false);
  });

  it("refuses everything for a repo name that isn't owner/name", () => {
    expect(isRepoLink("https://github.com/a/b/c/pull/5", "a/b/c")).toBe(false);
  });

  it("are the pull requests of the engine's board, only on its repo", () => {
    const tickets = [{ pr: 5 }, { pr: null }, { pr: 121 }] as Board["tickets"];
    expect(pullLinks({ repo: REPO, tickets })).toEqual([`${SITE}/pull/5`, `${SITE}/pull/121`]);
    expect(pullLinks({ repo: "evil.example/a/b", tickets })).toEqual([]);
    expect(pullLinks({ repo: REPO, tickets: [{ pr: "5?x=1" }] as never })).toEqual([]);
  });

  it("are also a report's pull requests, by number alone, whatever its text and links say", () => {
    const none = { merged: [], shipped: [], ready: [], stuck: [], sent_back: [], working: [] };
    const evil = "https://evil.example/";
    const one = { number: 1, pr: 9, title: evil, why: evil, link: evil, pr_link: evil };
    const report = { ...none, waiting: [one], working: [{ ...one, pr: null }], summary: evil };
    const links = (repo: string) => reportLinks(repo, report as unknown as CatchUp);
    expect(links(REPO)).toEqual([`${SITE}/pull/9`]);
    expect(links("")).toEqual([]); // no board yet
    expect(reportLinks(REPO, null)).toEqual([]);
  });
});
