// What no run's work may bring to GitHub, whichever machine it was done on (checkIncoming in
// engine/src/conductor/isolation.ts): a change to what GitHub runs, and secrets where the scan used
// to miss them.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commitFiles,
  gitGiven,
  gitIn,
  type RunClone,
  runClone,
} from "../../test-support/run-clone.ts";
import { bringBase, checkSettled, prClash } from "../src/conductor/clash-run.ts";
import { checkPaths } from "../src/conductor/commit-paths.ts";
import { withoutMentions } from "../src/conductor/commit-words.ts";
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
    ["writes it another way", [[".GitHub/workflows/x.yml", "on: push\n"]]],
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

  /** A commit of a folder of ten links to a folder of ten links, and so on, `levels` deep. */
  function nested(levels: number): void {
    const { dir } = run.clone;
    const file = gitGiven(dir, "x", "hash-object", "-w", "--stdin");
    const ten = (what: string) => Array.from({ length: 10 }, (_, i) => `${what}\tf${i}\n`).join("");
    let tree = gitGiven(dir, ten(`100644 blob ${file}`), "mktree");
    for (let i = 1; i < levels; i += 1) tree = gitGiven(dir, ten(`040000 tree ${tree}`), "mktree");
    const tip = gitIn(dir, "commit-tree", tree, "-p", "HEAD", "-m", "Many paths");
    gitIn(dir, "update-ref", "HEAD", tip);
  }

  it(
    "are refused before git lists them when a few folders come to a million paths",
    async () => {
      nested(6);
      const from = performance.now();
      await expect(checked()).rejects.toThrow("one of its commits changes too many paths");
      expect(performance.now() - from).toBeLessThan(5000);
    },
    GIT_HEAVY,
  );

  it(
    "pass with ten thousand",
    async () => {
      nested(4);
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

describe("the work of a run that settles a clash", { timeout: GIT_HEAVY }, () => {
  const SECRET = "secret-from-main.md";
  let run: RunClone;
  let newest: string;
  const git = (...args: string[]) => gitIn(run.clone.dir, ...args);
  beforeEach(async () => {
    run = await runClone("owner/repo", "istack/7/claude-code/1");
    // Merged on GitHub since: another line for the same file, and what the run itself mustn't bring.
    newest = await commitFiles(run.machine, [
      ["a.md", "theirs\n"],
      [".github/workflows/x.yml", "on: push\n"],
      [SECRET, `${github}\n`],
    ]);
    gitIn(run.machine, "push", "-q", "origin", "HEAD:main");
    gitIn(run.clone.mirror, "fetch", "-q", run.origin, "+refs/heads/main:refs/heads/main");
    await commitFiles(run.clone.dir, [["a.md", "ours\n"]]);
    await bringBase(run.clone, newest, process.env);
  });
  afterEach(() => run.close());

  /** Ends the merge of `commit` with these files. */
  async function settled(commit: string, files: [string, string][] = [["a.md", "both\n"]]) {
    try {
      git("merge", "-q", "--no-ff", "--no-commit", commit);
    } catch {} // they clash
    for (const [name, text] of files) await writeFile(join(run.clone.dir, name), text);
    git("add", "-A");
    git("commit", "-qm", "Merge the newest base");
  }
  async function checked() {
    const tip = await harvest(run.clone, run.attempt, process.env);
    await checkIncoming(run.clone, tip, process.env);
    await checkSettled(run.clone, tip, process.env);
  }

  it("names the files that clash and what changed them", async () => {
    const tip = await harvest(run.clone, run.attempt, process.env);
    const to = { branch: "main", commit: newest };
    expect(await prClash(run.clone.mirror, tip, to, process.env)).toEqual({
      ...to,
      files: [{ file: "a.md", by: [expect.stringMatching(/^commit \w+ \(Change a\.md\)$/)] }],
    });
  });

  it("may hold one merge of the newest base, whose own files aren't the run's", async () => {
    await settled(newest);
    await expect(checked()).resolves.toBeUndefined();
  });

  it.each([
    [
      "what GitHub runs, changed in the merge",
      ".github/workflows/x.yml",
      "on: pull_request\n",
      "it changes .github/",
    ],
    ["a secret written in the merge", "a.md", `${claude}\n`, "in a.md"],
    [
      "a clash left as it was",
      "a.md",
      null,
      "it didn't settle the clash: a.md still holds both sides",
    ],
  ])("is refused with %s", async (_name, file, text, why) => {
    const other: [string, string][] = file === "a.md" ? [] : [["a.md", "both\n"]];
    await settled(newest, text === null ? [] : [...other, [file, text]]);
    await expect(checked()).rejects.toThrow(why);
  });

  it("is refused with a merge of anything else, or a second one", async () => {
    const from = git("rev-parse", "HEAD");
    await settled(`${newest}~1`);
    await expect(checked()).rejects.toThrow("its branch has a merge");
    git("reset", "-q", "--hard", from);
    await settled(newest);
    git("switch", "-qc", "side", from);
    const side = await commitFiles(run.clone.dir, [["side.md", "one\n"]]);
    git("switch", "-q", "-");
    await settled(side, []);
    await expect(checked()).rejects.toThrow("its branch has a merge");
  });

  it("loses a mention in its own words, and never touches what the base brought", async () => {
    const theirs = await commitFiles(run.machine, [["b.md", "one\n"]]);
    gitIn(run.machine, "commit", "-q", "--amend", "-m", `Thanks @someone, for ${theirs}`);
    gitIn(run.machine, "push", "-q", "origin", "HEAD:main");
    gitIn(run.clone.mirror, "fetch", "-q", run.origin, "+refs/heads/main:refs/heads/main");
    newest = gitIn(run.machine, "rev-parse", "HEAD");
    await bringBase(run.clone, newest, process.env);
    git("commit", "-q", "--amend", "-m", "As @someone asked");
    await settled(newest);
    const made = await harvest(run.clone, run.attempt, process.env);
    await checkIncoming(run.clone, made, process.env);
    const tip = await withoutMentions(run.clone, made, process.env);
    await checkSettled(run.clone, tip, process.env);
    const at = (...args: string[]) => gitIn(run.clone.mirror, ...args);
    expect(at("rev-parse", `${tip}^2`, `${tip}^1^1`).split("\n")).toEqual([newest, run.clone.base]);
    expect(at("log", "-1", "--format=%s", `${tip}^1`)).toBe("As @\u200bsomeone asked");
    expect(at("rev-parse", `${tip}^{tree}`)).toBe(at("rev-parse", `${made}^{tree}`));
  });

  it("is refused without the newest base, however it looks", async () => {
    await commitFiles(run.clone.dir, [["a.md", "both\n"]]);
    await expect(checked()).rejects.toThrow("the newest changes aren't in its work");
  });
});

describe("the count of paths a commit changes", () => {
  const id = (n: number) => n.toString(16).padStart(40, "0");
  const entry = (mode: string, name: string, n: number) =>
    `${mode} ${name}\0${Buffer.from(id(n), "hex").toString("latin1")}`;
  /** Folders by id: 1 to 5 as `nested` makes them, with `more`. */
  const store = (more: Record<string, string>): Record<string, string> => {
    const level = (n: number) =>
      Array.from({ length: 10 }, (_, i) => entry(n ? "40000" : "100644", `f${i}`, n)).join("");
    const made = [1, 2, 3, 4, 5].map((n) => [id(n), level(n - 1)]);
    return { ...Object.fromEntries(made), ...more };
  };
  const count = (trees: Record<string, string>, ...roots: number[]) =>
    checkPaths(roots.map(id), async (ids) => ids.map((one) => trees[one] ?? ""));
  const many = "one of its commits changes too many paths";

  it("leaves out what was there and stays, however big", async () => {
    const big = entry("40000", "big", 5);
    const trees = store({ [id(20)]: big, [id(21)]: `${entry("100644", "a", 99)}${big}` });
    await expect(count(trees, 20, 21)).resolves.toBeUndefined();
    await expect(count(trees, 1, 21)).rejects.toThrow(many);
    await expect(count(trees, 21, 1)).rejects.toThrow(many); // taken away: listed as well
  });

  it("is of names' length too, and of how deep folders go", async () => {
    const long = Array.from({ length: 10 }, (_, i) => entry("40000", `${i}${"n".repeat(4000)}`, 3));
    await expect(count(store({ [id(20)]: long.join("") }), 1, 20)).rejects.toThrow(many);
    const deep = Array.from({ length: 300 }, (_, i) => [id(100 + i), entry("40000", "d", 101 + i)]);
    const trees = store({ ...Object.fromEntries(deep), [id(400)]: "" });
    await expect(count(trees, 1, 100)).rejects.toThrow("folders over 200 deep");
  });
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

  it.each([
    ["colours", `${colour}sk-\u001b[0m\u001b[K`],
    ["escaped colours", "sk-\\u001b[1m"],
    ["a character of no width", "sk-\u200b"],
    ["a byte order mark", "sk-\ufeff"],
  ])("finds a token with %s inside it, as text and as bytes", (_name, start) => {
    const text = `login: ${start}${claude.slice(3)}`;
    expect(findSecret(text)).toBe("an Anthropic API key");
    const bytes = Buffer.from(text).toString("latin1"); // as a file's are read
    expect(findSecret(bytes)).toBe("an Anthropic API key");
  });

  it("finds a token in UTF-16, whose every other byte is a NUL", () => {
    const text = Buffer.from(`login: ${github}\n`, "utf16le").toString("latin1");
    expect(findSecret(text)).toBe("a GitHub token");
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
    for (const text of [
      "[32m",
      "\\n",
      "[1;1;1;1;1",
      "sk-a ",
      "m",
      "\u001b[1;1;1",
      "\u200b",
      "\\u001b[",
    ]) {
      expect(findSecret(text.repeat(2_000_000 / text.length))).toBeNull();
    }
    expect(performance.now() - from).toBeLessThan(5000);
  });
});
