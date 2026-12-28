import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
    const steps = [{ number: 1, name: "Run pnpm e2e", conclusion: "failure" }];
    ciRun(world).jobs = [{ databaseId: 9, name: "e2e", conclusion: "failure", steps }];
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

  it.each(["SIGINT", "SIGTERM", "SIGHUP"] as const)(
    "stopped by %s, leaves no claude running and nothing of its own behind",
    async (signal) => {
      const { world, origin } = await setUp();
      const root = await mkdtemp(join(tmpdir(), "istack-review-stop-"));
      const file = (name: string) => join(root, name);
      const from = (path: string) =>
        JSON.stringify(pathToFileURL(join(import.meta.dirname, path)).href);
      await Promise.all(["bin", "tmp"].map((name) => mkdir(file(name))));
      await writeFile(file("world.json"), JSON.stringify(world));
      await writeFile(
        file("cli.mjs"),
        `import { readFileSync } from "node:fs";
import { fakePrGh } from ${from("../../test-support/github-pr-fake.ts")};
import { runCli } from ${from("../src/cli-run.ts")};
import { main } from ${from("../src/review/review-cli.ts")};
const world = JSON.parse(readFileSync(${JSON.stringify(file("world.json"))}, "utf8"));
runCli((argv) => main(argv, fakePrGh(world)));
`,
      );
      // A claude that never ends.
      const claude = `#!/bin/sh\necho $$ > '${file("pid.tmp")}'\nmv '${file("pid.tmp")}' '${file("pid")}'\nexec sleep 600\n`;
      await writeFile(file("bin/claude"), claude, { mode: 0o755 });
      const env = {
        ...{ ...process.env, PATH: `${file("bin")}:${process.env.PATH}`, TMPDIR: file("tmp") },
        ...{ ISTACK_DB: file("home/conductor.db"), ISTACK_REMOTE_URL: origin.url },
      };
      const args = [file("cli.mjs"), "--pr", "7", "--adapter", "fresh-agent", "--post"];
      const cli = spawn(process.execPath, args, { env, stdio: ["ignore", "ignore", "pipe"] });
      let said = "";
      cli.stderr.on("data", (text) => (said += text));
      const ended = once(cli, "exit");
      await expect.poll(() => existsSync(file("pid")), { timeout: 30_000 }).toBe(true);
      const pid = Number(await readFile(file("pid"), "utf8"));
      try {
        cli.kill(signal);
        expect(await ended).toEqual([1, null]);
        expect(() => process.kill(pid, 0)).toThrow("ESRCH");
        expect(said).toContain("Stopped: nothing was posted.");
        expect(await readdir(file("home/checks"))).toEqual([]);
        expect((await readdir(file("tmp"))).filter((name) => /review/.test(name))).toEqual([]);
      } finally {
        try {
          process.kill(pid, "SIGKILL");
        } catch {} // it has ended
      }
    },
  );

  it("refuses a bad PR number or adapter", async () => {
    const { gh } = await setUp();
    await expect(main(["--pr", "x"], gh)).rejects.toThrow(/^Usage: pnpm review/);
    await expect(main(["--pr", "7", "--adapter", "coderabbit"], gh)).rejects.toThrow(
      /unknown adapter coderabbit/,
    );
  });
});
