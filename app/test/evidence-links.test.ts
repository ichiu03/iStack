import { describe, expect, it } from "vitest";
import type { EvidencePage } from "../../engine/src/api.ts";
import { isRepoLink, pageLinks } from "../src/evidence-links.ts";

const REPO = "owner/repo";
const SITE = `https://github.com/${REPO}`;
const SHA = "a".repeat(40);

describe("the links an evidence page may open", () => {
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

  it("are the page's own links, only those of its repo", () => {
    const page = {
      repo: REPO,
      pr: { link: `${SITE}/pull/5` },
      ticket: { link: `${SITE}/issues/7` },
      ci: { link: `${SITE}/actions/runs/900` },
      guard: { link: null },
      proofComment: { link: "https://evil.example/x" },
      criteria: [{ proof: [{ link: `${SITE}/actions/runs/900/artifacts/77` }, { link: null }] }],
    } as unknown as EvidencePage;
    expect(pageLinks(page)).toEqual([
      `${SITE}/pull/5`,
      `${SITE}/issues/7`,
      `${SITE}/actions/runs/900`,
      `${SITE}/actions/runs/900/artifacts/77`,
    ]);
  });
});
