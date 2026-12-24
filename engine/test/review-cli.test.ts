import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ciRun, fakePrGh, prWorld, writes } from "../../test-support/github-pr-fake.ts";
import { originWithPr, PR_ROWS } from "../../test-support/review-fixtures.ts";
import type { Gh } from "../src/gh.ts";
import { readRepo, registryPath } from "../src/registry.ts";
import { judgedHead, staleBody } from "../src/review/comment.ts";
import { main } from "../src/review/review-cli.ts";

const repo = await readRepo(registryPath(join(import.meta.dirname, "../src")));

async function setUp() {
  const root = await mkdtemp(join(tmpdir(), "istack-review-cli-test-"));
  const origin = await originWithPr(root, { "src/add.ts": "export const add = 1;\n" });
  process.env.ISTACK_REMOTE_URL = origin.url;
  const world = prWorld(repo, origin.head);
  world.pr.body = PR_ROWS;
  const calls: string[][] = [];
  return { world, calls, gh: fakePrGh(world, calls), origin };
}

afterEach(() => {
  delete process.env.ISTACK_REMOTE_URL;
});

describe("pnpm review", { timeout: 60_000 }, () => {
  it("prints the result and writes nothing to GitHub without --post", async () => {
    const { gh, calls } = await setUp();
    const out = await main(["--pr", "7", "--adapter", "fake"], gh);
    const result = JSON.parse(out.slice(0, out.lastIndexOf("}") + 1));
    expect(result).toMatchObject({ verdict: "ship", adapter: "fake" });
    expect(result.criteria.map((c: { id: string }) => c.id)).toEqual(["C1", "C2"]);
    expect(out.endsWith("Not posted (no --post).")).toBe(true);
    expect(writes(calls)).toEqual([]);
  });

  it("with --post, posts one review comment, then edits it on the next run", async () => {
    const { gh, world, calls } = await setUp();
    expect(await main(["--pr", "7", "--post"], gh)).toMatch(/Review comment created \(id \d+\)\.$/);
    expect(await main(["--pr", "7", "--post"], gh)).toMatch(/Review comment edited \(id \d+\)\.$/);
    expect(world.comments).toHaveLength(1);
    expect(world.comments[0]?.body).toContain("### iStack review: ship");
    expect(
      writes(calls).every((call) => call.some((arg) => /issues\/(7\/)?comments/.test(arg))),
    ).toBe(true);
  });

  it("with CI red, posts fix with the failing jobs and runs no adapter", async () => {
    const { gh, world } = await setUp();
    Object.assign(ciRun(world), { conclusion: "failure" });
    ciRun(world).jobs = [{ databaseId: 9, name: "e2e", conclusion: "failure", steps: [] }];
    const out = await main(["--pr", "7", "--adapter", "claude", "--post"], gh);
    expect(JSON.parse(out.slice(0, out.lastIndexOf("}") + 1))).toMatchObject({
      verdict: "fix",
      adapter: "ci",
    });
    expect(world.comments[0]?.body).toContain("CI job e2e ended failure");
  });

  it("when the head moves during the review, posts no verdict and only marks the old one stale", async () => {
    const { gh, world, origin } = await setUp();
    await main(["--pr", "7", "--post"], gh);
    const before = world.comments[0]?.body ?? "";
    // The next review would say fix (CI red); the PR gets a new head while it runs.
    Object.assign(ciRun(world), { conclusion: "failure" });
    const moved = "e".repeat(40);
    let views = 0;
    const moving: Gh = async (args) => {
      const out = await gh(args);
      if (args[0] === "pr" && args[1] === "view" && ++views === 1) world.pr.headRefOid = moved;
      return out;
    };
    const out = await main(["--pr", "7", "--post"], moving);
    expect(out).toMatch(/"verdict": "fix"/);
    expect(out.endsWith(`Not posted: the PR's head moved to ${moved} during the review.`)).toBe(
      true,
    );
    expect(world.comments).toHaveLength(1);
    expect(world.comments[0]?.body).toBe(staleBody(before, moved));
    expect(world.comments[0]?.body).toContain("### iStack review: ship");
    expect(judgedHead(world.comments[0]?.body ?? "")).toBe(origin.head);
  });

  it("refuses a bad PR number or adapter", async () => {
    const { gh } = await setUp();
    await expect(main(["--pr", "x"], gh)).rejects.toThrow(/^Usage: pnpm review/);
    await expect(main(["--pr", "7", "--adapter", "coderabbit"], gh)).rejects.toThrow(
      /unknown adapter coderabbit/,
    );
  });
});
