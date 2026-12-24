// What no run's work may bring to GitHub, whichever machine it was done on (checkIncoming in
// engine/src/conductor/isolation.ts): a change to what GitHub runs, and secrets where the scan used
// to miss them.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commitFiles,
  gitGiven,
  gitIn,
  type RunClone,
  runClone,
} from "../../test-support/run-clone.ts";
import { checkIncoming, harvest } from "../src/conductor/isolation.ts";
import { findSecret } from "../src/conductor/secrets.ts";

const GIT_HEAVY = 30_000; // as in conductor-isolation.test.ts
/** Built here, never written whole in the repo. */
const github = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;
const claude = `sk-${"ant"}-oat01-${"a1B2c3D4e5".repeat(4)}`;
const openai = `sk-${"proj"}-${"a1B2c3D4e5".repeat(4)}`;

describe("a run's commits, on the user's Mac too", () => {
  let run: RunClone;
  beforeEach(async () => {
    run = await runClone("owner/repo", "istack/7/claude-code/1");
  }, GIT_HEAVY);
  afterEach(() => run.close());

  /** The engine's look at what is on the run's branch in its clone. */
  async function checked() {
    const tip = await harvest(run.clone, run.attempt, process.env);
    await checkIncoming(run.clone, tip, process.env);
  }

  it.each([
    ["adds a workflow", [[".github/workflows/x.yml", "on: push\n"]]],
    [
      "adds one and takes it out again",
      [
        [".github/workflows/x.yml", "on: push\n"],
        [".github/workflows/x.yml", null],
        ["a.md", "one\n"],
      ],
    ],
    ["changes an action", [[".github/actions/x/action.yml", "name: x\n"]]],
  ] as [string, [string, string | null][]][])(
    "are refused in plain words when one of them %s",
    async (_name, files) => {
      await commitFiles(run.clone.dir, files);
      await expect(checked()).rejects.toThrow(
        `it changes ${files[0]?.[0]}. GitHub can run what is in .github as soon as it is pushed, before you have seen it, so nothing was pushed. Make that change yourself`,
      );
    },
    GIT_HEAVY,
  );

  it(
    "pass when they only name or neighbour such a folder",
    async () => {
      await commitFiles(run.clone.dir, [
        ["docs/.github/workflows/x.yml", "on: push\n"],
        [".github-notes.md", "one\n"],
      ]);
      await expect(checked()).resolves.toBeUndefined();
    },
    GIT_HEAVY,
  );

  it(
    "are refused when a secret is the name of an empty folder",
    async () => {
      const { dir } = run.clone;
      const empty = gitIn(dir, "hash-object", "-t", "tree", "-w", "/dev/null");
      const names = `${gitIn(dir, "ls-tree", "HEAD")}\n040000 tree ${empty}\t${github}\n`;
      const tree = gitGiven(dir, names, "mktree");
      const tip = gitIn(dir, "commit-tree", tree, "-p", "HEAD", "-m", "Add a folder");
      gitIn(dir, "update-ref", "HEAD", tip);
      await expect(checked()).rejects.toThrow("a GitHub token in a file name");
    },
    GIT_HEAVY,
  );
});

describe("the secret scan's view of captured output", () => {
  const colour = "\u001b[1;32m";
  it.each([
    ["after a colour code", (token: string) => `login: ${colour}${token}\u001b[0m`],
    ["after a colour code in JSON", (token: string) => `{"out":"\\u001b[32m${token}\\u001b[0m"}`],
    ["after an escaped newline", (token: string) => `{"out":"login:\\n${token}\\n"}`],
    ["after an escaped tab", (token: string) => `"login:\\t${token}"`],
  ])("finds a token %s", (_name, written) => {
    expect(findSecret(written(claude))).toBe("an Anthropic API key");
    expect(findSecret(written(github))).toBe("a GitHub token");
    expect(findSecret(written(openai))).toBe("an OpenAI API key");
    const url = `https://me:${"hunter"}2@example.com`;
    expect(findSecret(written(url))).toBe("a password in a URL");
  });

  it("finds a token with a word run into it", () => {
    expect(findSecret(`TOKEN_${claude}`)).toBe("an Anthropic API key");
    expect(findSecret(`x${github}`)).toBe("a GitHub token");
  });

  it("still passes long names that only look like a token's start", () => {
    for (const name of ["task-list-with-a-very-long-name-that-goes-on-and-on", "disk-usage-report"])
      expect(findSecret(`see ${name}.md`)).toBeNull();
  });

  it("stays quick on text of the shapes it looks behind", () => {
    const from = performance.now();
    for (const text of ["[32m", "\\n", "[1;1;1;1;1", "sk-a ", "m"]) {
      expect(findSecret(text.repeat(2_000_000 / text.length))).toBeNull();
    }
    expect(performance.now() - from).toBeLessThan(5000);
  });
});
