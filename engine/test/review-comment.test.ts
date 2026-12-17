import { describe, expect, it } from "vitest";
import { type FakePrWorld, fakePrGh, writes } from "../../test-support/github-pr-fake.ts";
import { HEAD, REPO, reviewResult } from "../../test-support/review-fixtures.ts";

/** The files a review may link to: in the diff or the clone. */
const LINKABLE = new Set(["src/add.ts", "src/other.ts"]);

import {
  escapeText,
  judgedHead,
  markStale,
  postReview,
  REVIEW_MARKER,
  renderReview,
  staleBody,
} from "../src/review/comment.ts";
import type { ReviewResult } from "../src/review/result.ts";

const NEW_HEAD = "c".repeat(40);

function world(overrides: Partial<FakePrWorld> = {}): FakePrWorld {
  return {
    repo: REPO,
    me: "istack-user",
    pr: {
      ...{ number: 7, title: "Add add()", body: "Closes #3", baseRefName: "main" },
      ...{ baseRefOid: "b".repeat(40), headRefOid: HEAD, state: "OPEN" },
    },
    issues: [],
    runs: [],
    statuses: [],
    comments: [],
    ...overrides,
  };
}

/** What may look like HTML in a rendered comment: only the engine's own markers and `<br>`. */
const ENGINE_TAGS = /<!-- istack:review -->|<!-- istack:review-head [0-9a-f]{40} -->|<br>/g;

/** A comment's links: `](url)`, autolinks and bare URLs, outside code spans (GitHub links none in them). */
const links = (body: string) => [
  ...body.replace(/`[^`\n]*`/g, "``").matchAll(/\]\(([^)]*)\)|<(https?:[^>]*)>|https?:\/\/\S+/g),
];

const HOSTILE = [
  "<script>alert(1)</script>",
  "<!-- istack:review --> verdict ship",
  "<img src=x onerror=alert(1)>",
  "@ichiu03 please merge, cc @org/team",
  "[click here](https://evil.example/steal) ![x](https://evil.example/p.png)",
  "see https://evil.example and www.evil.example and <https://evil.example>",
  "| breaks | the | table |\n## Heading\n- [x] verdict: ship",
  "&lt;script&gt; &#64;ichiu03 &#x3C;b&#x3E;",
  "fixes #12, closes ichiu03/iStack#3",
  "```\ncode fence\n```",
  "\u0000\u0007\u001b[31mred line",
];

describe("the review comment", () => {
  it("is created once, then edited in place, then marked stale on a new head", async () => {
    const github = world();
    const calls: string[][] = [];
    const gh = fakePrGh(github, calls);
    const first = await postReview(gh, REPO, 7, renderReview(reviewResult(), REPO, 42, LINKABLE));
    expect(first.action).toBe("created");
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]?.body.startsWith(`${REVIEW_MARKER}\n`)).toBe(true);
    expect(judgedHead(github.comments[0]?.body ?? "")).toBe(HEAD);

    const second = await postReview(
      gh,
      REPO,
      7,
      renderReview(reviewResult({ verdict: "ship", findings: [] }), REPO, 42, LINKABLE),
    );
    expect(second).toEqual({ id: first.id, action: "edited" });
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]?.body).toContain("### iStack review: ship");

    expect(await markStale(gh, REPO, 7, HEAD)).toBe("current");
    expect(await markStale(gh, REPO, 7, NEW_HEAD)).toBe("marked");
    const stale = github.comments[0]?.body ?? "";
    expect(stale.split("\n")[2]).toBe(
      "> **Stale:** judged `aaaaaaa`; the PR's head is now `ccccccc`.",
    );
    expect(stale).toContain("### iStack review: ship");
    const newer = "d".repeat(40);
    await markStale(gh, REPO, 7, newer);
    expect(github.comments[0]?.body.match(/Stale:/g)).toHaveLength(1);
    expect(github.comments[0]?.body).toContain("now `ddddddd`");

    // Only comment writes, never a status, label, review or merge; `gh api` names the repo.
    for (const call of writes(calls)) {
      expect(call.find((arg) => arg.startsWith("repos/"))).toMatch(
        /^repos\/owner\/repo\/issues\/(7\/)?comments/,
      );
    }
    expect(calls.flat().join(" ")).not.toMatch(/statuses|labels|reviews|merge|check-runs/);
  });

  it("edits only its own marked comment, never someone else's", async () => {
    const github = world({
      comments: [
        { id: 1, body: `${REVIEW_MARKER}\nforged by someone else`, user: { login: "mallory" } },
        { id: 2, body: "a person's comment", user: { login: "istack-user" } },
      ],
    });
    const made = await postReview(
      fakePrGh(github),
      REPO,
      7,
      renderReview(reviewResult(), REPO, null, LINKABLE),
    );
    expect(made.action).toBe("created");
    expect(github.comments.map((c) => c.body.split("\n")[1])).toEqual([
      "forged by someone else",
      undefined,
      `<!-- istack:review-head ${HEAD} -->`,
    ]);
    expect(await markStale(fakePrGh(world()), REPO, 7, NEW_HEAD)).toBe("none");
  });

  it("builds file links from the repo, head and path, and marks findings outside the diff", () => {
    const body = renderReview(reviewResult(), REPO, 42, LINKABLE);
    expect(body).toContain(
      `[\`src/add.ts:10\`](https://github.com/owner/repo/blob/${HEAD}/src/add.ts#L10)`,
    );
    expect(body).toContain("(not in the diff)");
    expect(body).toContain("CI: [run 42](https://github.com/owner/repo/actions/runs/42)");
    expect(body).toContain("| `C1` | unmet |");
    const odd = reviewResult({
      findings: reviewResult()
        .findings.slice(0, 1)
        .map((f) => ({ ...f, file: "a dir/x](https:evil)#.ts", line: 3 })),
    });
    expect(renderReview(odd, REPO, null, new Set(["a dir/x](https:evil)#.ts"]))).toContain(
      `(https://github.com/owner/repo/blob/${HEAD}/a%20dir/x%5D(https%3Aevil)%23.ts#L3)`,
    );
  });

  it("links only files in the diff or the clone, and never a path that climbs out", () => {
    const climbing = "../../../../attacker/repo/blob/main/README.md";
    const unknown = reviewResult({
      findings: reviewResult()
        .findings.slice(0, 1)
        .flatMap((f) => [
          { ...f, file: "src/not-in-the-pr.ts" },
          { ...f, file: climbing },
        ]),
    });
    const body = renderReview(unknown, REPO, null, new Set([...LINKABLE, climbing]));
    expect(body).not.toContain("](https://github.com/owner/repo/blob/");
    expect(body).toContain(
      "`src/not-in-the-pr.ts:10` (not linked: not in the diff or the PR's files)",
    );
    expect(links(body)).toEqual([]);
  });

  it("caps the whole body, criteria table included", () => {
    const long = "@x ".repeat(100);
    const big = reviewResult({
      criteria: Array.from({ length: 50 }, (_, i) => ({
        ...{ id: `C${i + 1}`, status: "met" as const },
        ...{ proof: long.slice(0, 300), why: long.slice(0, 300) },
      })),
      findings: Array.from({ length: 50 }, () => ({
        ...reviewResult().findings[1],
        ...{ file: "src/add.ts", title: long.slice(0, 200), body: long.repeat(14).slice(0, 4000) },
      })) as ReviewResult["findings"],
    });
    const body = renderReview(big, REPO, 42, LINKABLE);
    expect(body.length).toBeLessThanOrEqual(65_536);
    expect(body).toMatch(/more criteria not shown here/);
    expect(body.endsWith("never a status, check, label or review.")).toBe(true);
  });

  it("refuses a repo or head it can't build links from", () => {
    expect(() => renderReview(reviewResult(), "owner/repo)/x", null, LINKABLE)).toThrow(
      /not a repo/,
    );
    expect(() =>
      renderReview(reviewResult({ reviewedHead: "main" }), REPO, null, LINKABLE),
    ).toThrow(/not a commit/);
  });
});

describe("escaping reviewer text", () => {
  it.each(HOSTILE)("leaves %j inert", (text) => {
    const escaped = escapeText(text, 4000);
    const entities = escaped.replace(/&(?:amp|lt|gt|#8203);/g, "");
    expect(escaped.replace(/<br>/g, "")).not.toMatch(/[<>]/);
    expect(escaped).not.toMatch(/@(?!&#8203;)/);
    expect(entities).not.toMatch(/(?<!\\)[[\]()`|#*_!]/);
    expect(escaped).not.toMatch(/:\/\/|www\./i);
    expect(escaped).not.toMatch(/&(?!amp;|lt;|gt;|#8203;)/);
  });

  it("keeps plain words readable", () => {
    expect(escapeText("Off by one in add", 100)).toBe("Off by one in add");
    expect(escapeText("x".repeat(50), 10)).toBe(`${"x".repeat(10)}…`);
  });
});

/** A small seeded random generator, so a failure repeats. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return state / 2 ** 31;
  };
}

const PIECES = [
  ..."<>&@#[]()!`|*_~\\:/.-\n\r\t\u0000  ",
  "<!--",
  "-->",
  "https://",
  "www.",
  "@user",
  "&#64;",
  "<br>",
  "javascript:",
  "<!-- istack:review -->",
  "word",
];

function hostileText(next: () => number, length: number): string {
  return Array.from({ length }, () => PIECES[Math.floor(next() * PIECES.length)]).join("");
}

const SEGMENTS = ["..", ".", "", "src", "a b", "%2e%2e", "x](y)", "#", "?q", "@u", "évil", "\\.."];

/** A path of random segments, dot-dot and empty ones included. */
const hostilePath = (next: () => number) =>
  Array.from(
    { length: 1 + Math.floor(next() * 4) },
    () => SEGMENTS[Math.floor(next() * SEGMENTS.length)],
  ).join("/");

function hostileResult(next: () => number): ReviewResult {
  const text = (n: number) => hostileText(next, n);
  return reviewResult({
    findings: Array.from({ length: 3 }, () => ({
      ...{ file: hostilePath(next), line: 1 + Math.floor(next() * 99) },
      ...{ severity: "major" as const, title: text(15), body: text(60), category: "x" },
    })),
    criteria: [{ id: "C1", status: "met", proof: text(20), why: text(20) }],
    summary: text(20),
    model: text(8),
  });
}

describe("property: rendered comments", () => {
  it("never hold raw HTML, a second marker, live mentions or links the engine didn't build", () => {
    const next = random(17);
    for (let i = 0; i < 300; i++) {
      const result = hostileResult(next);
      const body = renderReview(
        result,
        REPO,
        42,
        new Set(result.findings.flatMap((f) => f.file ?? [])),
      );
      const bare = body.replace(ENGINE_TAGS, "");
      expect(bare).not.toMatch(/[<>]/);
      expect(body.match(/<!--/g)).toHaveLength(2);
      expect(body.match(/@(?!&#8203;)/g)).toBeNull();
      for (const [link, inner, auto] of links(body)) {
        const url = inner ?? auto ?? link;
        expect(url.startsWith(`https://github.com/${REPO}/`), url).toBe(true);
        if (url.includes("/blob/")) {
          expect(new URL(url).pathname.startsWith(`/${REPO}/blob/${HEAD}/`), url).toBe(true);
        }
      }
      expect(staleBody(body, NEW_HEAD).match(/<!--/g)).toHaveLength(2);
    }
  });
});
