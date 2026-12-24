// What no run's work may bring to GitHub, whichever machine it was done on (checkIncoming in
// engine/src/conductor/isolation.ts): a change to what GitHub runs, and secrets where the scan used
// to miss them.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commitFiles,
  gitGiven,
  gitIn,
  type RunClone,
  runClone,
} from "../../test-support/run-clone.ts";
import { bringBase, clashesSettled, prClash, startMerge } from "../src/conductor/clash-run.ts";
import { checkPaths } from "../src/conductor/commit-paths.ts";
import { withoutMentions } from "../src/conductor/commit-words.ts";
import { checkIncoming, harvest, saveWork } from "../src/conductor/isolation.ts";
import { findNewSecret, findSecret } from "../src/conductor/secrets.ts";
import { checkSettled } from "../src/conductor/settled.ts";

const GIT_HEAVY = 30_000; // as in conductor-isolation.test.ts
/** Built here, never written whole in the repo. */
const github = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;
const claude = `sk-${"ant"}-oat01-${"a1B2c3D4e5".repeat(4)}`;
const SAYS_NOTHING = { body: "", before: "" };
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
    await checkSettled(run.clone, tip, SAYS_NOTHING, process.env);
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

  it.each([["before"], ["after"]])(
    "is refused with a merge of anything else, or a second one %s that of the base",
    async (when) => {
      const from = git("rev-parse", "HEAD");
      await settled(`${newest}~1`);
      await expect(checked()).rejects.toThrow("its branch has a merge");
      git("reset", "-q", "--hard", from);
      if (when === "after") await settled(newest);
      git("switch", "-qc", "side", from);
      const side = await commitFiles(run.clone.dir, [["side.md", "one\n"]]);
      git("switch", "-q", "-");
      await settled(side, []);
      if (when === "before") await settled(newest);
      await expect(checked()).rejects.toThrow("its branch has a merge");
    },
  );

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
    await checkSettled(run.clone, tip, SAYS_NOTHING, process.env);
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

describe("a file that both sides of a clash changed", { timeout: GIT_HEAVY }, () => {
  /** What the pattern takes for a password, on the base long before the run. */
  const OLD = `postgres://${"postgres"}:postgres@localhost/test`;
  const LINES = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  type Files = [string, string | null][];
  let run: RunClone;
  afterEach(() => run.close());
  const git = (...args: string[]) => gitIn(run.clone.dir, ...args);
  const put = (name: string, text: string) => writeFile(join(run.clone.dir, name), text);

  /** `before` on both sides, then a change on each, and the merge of theirs begun as the engine does. */
  async function clash(before: Files, theirs: Files, ours: Files, begins = true) {
    run = await runClone("owner/repo", "istack/7/claude-code/1");
    const merged = async (files: Files) => {
      const made = await commitFiles(run.machine, files);
      gitIn(run.machine, "push", "-q", "origin", "HEAD:main");
      gitIn(run.clone.mirror, "fetch", "-q", run.origin, "+refs/heads/main:refs/heads/main");
      return made;
    };
    await merged(before);
    git("fetch", "-q", run.clone.mirror, "refs/heads/main");
    git("reset", "-q", "--hard", "FETCH_HEAD");
    run.clone.base = await commitFiles(run.clone.dir, ours);
    gitIn(run.clone.mirror, "fetch", "-q", run.clone.dir, "HEAD");
    const newest = await merged(theirs);
    await bringBase(run.clone, newest, process.env);
    if (begins) merge(newest);
  }
  function merge(what: string) {
    try {
      git("-c", "merge.conflictStyle=diff3", "merge", "-q", "--no-ff", "--no-commit", what);
    } catch {} // they clash
  }
  /** Ends the merge with the clone's files as they are, and has the engine look at it. */
  async function handedIn(body = "", before = "") {
    git("add", "-A");
    git("commit", "-qm", "Merge the newest base", "--allow-empty");
    const tip = await harvest(run.clone, run.attempt, process.env);
    await checkIncoming(run.clone, tip, process.env);
    await checkSettled(run.clone, tip, { body, before }, process.env);
  }

  /** What the reviewer and the user are told of the work handed in. */
  const settledIn = (body = "") => {
    const head = git("rev-parse", "HEAD");
    return clashesSettled(run.clone.mirror, { head, branch: "main", body }, process.env);
  };

  it("is all that is saved of a run that did something: not the merge as the engine began it", async () => {
    const [before, theirs, ours]: Files[] = ["1", "theirs", "ours"].map((at) => [
      ["a.md", lines(0, at)],
    ]);
    await clash(before as Files, theirs as Files, ours as Files, false);
    const g = async (args: string[], vars: NodeJS.ProcessEnv) =>
      execFileSync("git", ["-C", run.clone.dir, ...args], {
        ...{ encoding: "utf8", env: { ...process.env, ...vars } },
      }).trim();
    const index = join(run.dir, "begun.index");
    run.clone.begun = await startMerge(g, run.clone.merged as string, index);
    expect(await saveWork(run.clone, run.attempt, process.env)).toBeNull();
    await put("a.md", lines(0, "both"));
    expect(await saveWork(run.clone, run.attempt, process.env)).toMatchObject({
      ...{ saved: expect.any(String), lost: null, further: true },
    });
  });

  it("is named to the reviewer when it changed files that didn't clash, and when it undoes others' work", async () => {
    const before: Files = ["a.md", "back.md", "gone.md", "line.md", "mine.md", "more.md"].map(
      (name) => [name, lines(0, "1")],
    );
    const theirs: Files = before.map(([name]) => [name, lines(0, "theirs")]);
    await clash(
      before,
      [...theirs, ["new.md", "one\n"]],
      [
        ["a.md", lines(0, "ours")],
        ["line.md", lines(8, "ours")],
      ],
    );
    await put("a.md", lines(0, "both"));
    await put("back.md", lines(0, "1"));
    await rm(join(run.clone.dir, "new.md"));
    await put("line.md", lines(8, "ours").replace("1\n", "other\n"));
    await put("more.md", `${lines(0, "theirs")}10\n`);
    await put("own.md", "mine\n");
    await handedIn();
    const byHand = "it didn't clash, and was changed by hand in the merge";
    const undoes = `${byHand}, which takes back something others changed there.`;
    expect((await settledIn()).lines).toEqual([
      expect.stringMatching(/^a\.md: Changed on main by/),
      ...[`back.md: ${undoes}`, `line.md: ${undoes}`, `new.md: ${undoes}`],
      ...[`more.md: ${byHand}.`, `own.md: ${byHand}.`],
    ]);
  });

  describe("is named to the reviewer when a later commit takes others' work back", () => {
    const TAKES = "it didn't clash, and a later commit takes back something others changed there.";
    /** The clash settled, with what else the others did, and then these files in a commit of their own. */
    async function since(more: [Files, Files, Files], after: Files) {
      const [before, theirs, ours] = more.map((files, i) => [
        ["a.md", lines(0, ["1", "theirs", "ours"][i] as string)],
        ...files,
      ]) as [Files, Files, Files];
      await clash(before, theirs, ours);
      await put("a.md", lines(0, "both"));
      await handedIn();
      await commitFiles(run.clone.dir, after);
      await handedIn();
      return (await settledIn()).lines.slice(1);
    }

    it("a file put back as it was, a new one gone, and one of theirs back that they had deleted", async () => {
      const old = (name: string): Files => [[name, lines(4, "old")]];
      const said = await since(
        [
          [...old("b.md"), ...old("gone.md"), ...old("whole.md")],
          [
            ["b.md", lines(4, "theirs")],
            ["gone.md", null],
            ["new.md", "one\n"],
            ["whole.md", lines(4, "theirs")],
          ],
          [],
        ],
        [...old("b.md"), ...old("gone.md"), ["new.md", null]],
      );
      expect(said).toEqual([`b.md: ${TAKES}`, `new.md: ${TAKES}`, `gone.md: ${TAKES}`]);
    });

    it("only a line they had deleted is back, in a file this work changed too", async () => {
      const text = (first: string, last: string) => `${first}\n${lines(0, "1")}${last}\n`;
      const without = (last: string) => `${lines(0, "1")}${last}\n`;
      const more: [Files, Files, Files] = [
        [["b.md", text("dropped", "last")]],
        [["b.md", without("last")]],
        [["b.md", text("dropped", "ours")]],
      ];
      expect(await since(more, [["b.md", `${without("ours")}more\n`]])).toEqual([]);
      await run.close();
      const back: Files = [["b.md", `new\n${text("dropped", "ours")}`]];
      expect(await since(more, back)).toEqual([`b.md: ${TAKES}`]);
    });

    it("whatever either side or that commit calls the file, and not when it only moved", async () => {
      const more: [Files, Files, Files] = [
        [["b.md", lines(4, "old")]],
        [
          ["b.md", lines(4, "theirs")],
          ["new.md", lines(2, "new")],
        ],
        [
          ["b.md", null],
          ["ours.md", lines(4, "old")],
        ],
      ];
      const after: Files = [
        ["ours.md", null],
        ["later.md", lines(4, "old")],
        ["new.md", null],
        ["place.md", lines(2, "new")],
      ];
      expect(await since(more, after)).toEqual([`ours.md: ${TAKES}`]);
    });

    it("but not what the others took back themselves, in a newer base", async () => {
      const all = (at: string): Files => ["b.md", "c.md", "d.md"].map((n) => [n, lines(4, at)]);
      const mine = LINES.with(0, "mine").with(4, "old");
      const ours: Files = [
        ["c.md", `${mine.join("\n")}\n`],
        ["d.md", null],
        ["moved.md", lines(4, "old")],
      ];
      expect(await since([all("old"), all("theirs"), ours], [])).toEqual([]);
      const newer = LINES.with(4, "old").with(8, "newer");
      const newest = await commitFiles(run.machine, [
        ...all("old"),
        ["c.md", `${newer.join("\n")}\n`],
      ]);
      gitIn(run.machine, "push", "-q", "origin", "HEAD:main");
      gitIn(run.clone.mirror, "fetch", "-q", run.origin, "+refs/heads/main:refs/heads/main");
      git("fetch", "-q", run.clone.mirror, "refs/heads/main");
      merge(newest);
      git("commit", "-qm", "Merge the newest base", "--allow-empty");
      gitIn(run.clone.mirror, "fetch", "-q", run.clone.dir, "HEAD");
      expect((await settledIn()).lines).toEqual([expect.stringMatching(/^a\.md: /)]);
    });
  });

  const lines = (at: number, text: string) => `${LINES.with(at, text).join("\n")}\n`;

  describe("may hold what looks like a secret", () => {
    const withOld = (at: number, text: string) => `${OLD}\n${lines(at, text)}`;
    const before: Files = [["a.md", withOld(0, "1")]];

    it("that was there before, in the file that clashes", async () => {
      await clash(before, [["a.md", withOld(4, "theirs")]], [["a.md", withOld(4, "ours")]]);
      await put("a.md", withOld(4, "both"));
      await expect(handedIn()).resolves.toBeUndefined();
    });

    it("that was there before, in one git merged by itself", async () => {
      const files: Files = [...before, ["b.md", "one\n"]];
      const theirs: Files = [
        ["a.md", withOld(0, "theirs")],
        ["b.md", "theirs\n"],
      ];
      await clash(files, theirs, [
        ["a.md", withOld(8, "ours")],
        ["b.md", "ours\n"],
      ]);
      await put("b.md", "both\n");
      await expect(handedIn()).resolves.toBeUndefined();
    });

    it("that was there before, in the file the work moved, and no other", async () => {
      const moved: Files = [
        ["a.md", null],
        ["b.md", withOld(4, "ours")],
      ];
      await clash(before, [["a.md", withOld(4, "theirs")]], moved);
      await put("b.md", withOld(4, "both"));
      await expect(handedIn()).resolves.toBeUndefined();
      await put("other.md", `${OLD}\n`);
      await expect(handedIn()).rejects.toThrow("a password in a URL in other.md");
    });

    it.each([
      ["another beside it", `${OLD} ${github}`, "a GitHub token in a.md"],
      [
        "another of its kind",
        `${OLD}\n${OLD.replace("localhost", "db.example.com")}`,
        "a password in a URL in a.md",
      ],
      ["its place in another file", "gone", "a password in a URL in other.md"],
      ["the whole file, as another too", "copied", "a password in a URL in z.md"],
    ])("but not a new one: %s", async (_name, text, why) => {
      await clash(before, [["a.md", withOld(4, "theirs")]], [["a.md", withOld(4, "ours")]]);
      await put("a.md", withOld(4, "both").replace(OLD, text));
      if (text === "gone") await put("other.md", `${OLD}\n`);
      if (text === "copied") {
        await put("a.md", withOld(4, "both"));
        await put("z.md", withOld(4, "both")); // git names the first path alone, a.md
      }
      await expect(handedIn()).rejects.toThrow(why);
    });
  });

  describe("isn't settled while git's markers are in it", () => {
    const HELD = "still holds both sides";
    const three = (eol = "\n") => ["one", "two", "three", ""].join(eol);
    const sides = (name: string, eol?: string): [Files, Files, Files] => [
      [[name, three(eol)]],
      [[name, three(eol).replace("two", "theirs")]],
      [[name, three(eol).replace("two", "ours")]],
    ];
    const text = (name: string) => readFile(join(run.clone.dir, name), "utf8");

    it("of another size, by .gitattributes", async () => {
      const [before, theirs, ours] = sides("a.md");
      await clash([...before, [".gitattributes", "*.md conflict-marker-size=20\n"]], theirs, ours);
      expect(await text("a.md")).toContain("<".repeat(20));
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
    });

    it.each([["--merge"], ["--conflict=diff3"]])("made again by git checkout %s", async (how) => {
      await clash(...sides("a.md"));
      git("checkout", "-q", how, "--", "a.md");
      expect(await text("a.md")).toMatch(/^>>>>>>> theirs$/m);
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
    });

    it("in a file of Windows lines, merged again by its tag", async () => {
      await clash(...sides("a.md", "\r\n"), false);
      merge("newest-base");
      expect(await text("a.md")).toMatch(/^>>>>>>> newest-base\r\n/m);
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
    });

    it("in a file that one side moved, merged again by its tag", async () => {
      const long = (at: string) => `${lines(0, "1")}${three().replace("two", at)}`;
      const before: Files = [["c.txt", long("two")]];
      await clash(
        before,
        [["c.txt", long("theirs")]],
        [
          ["c.txt", null],
          ["d.txt", long("ours")],
        ],
        false,
      );
      merge("newest-base");
      expect(await text("d.txt")).toMatch(/^>>>>>>> newest-base:c\.txt$/m);
      await expect(handedIn()).rejects.toThrow(`d.txt ${HELD}`);
    });

    it.each([
      ["last", /^>>>>>>> .*\n/m],
      ["first and last", /^(?:>>>>>>>|<<<<<<<) .*\n/gm],
    ])("though the %s of them went", async (_name, gone) => {
      await clash(...sides("a.md"));
      await put("a.md", (await text("a.md")).replace(gone, ""));
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
    });

    it("of a size smaller than usual, by .gitattributes, whoever wrote that there", async () => {
      const [before, theirs, ours] = sides("a.md");
      const small: Files = [[".gitattributes", "*.md conflict-marker-size=5\n"]];
      await clash([...before, ...small], theirs, ours);
      expect(await text("a.md")).toMatch(/^<{5} HEAD$/m);
      await put(".gitattributes", "");
      await put("a.md", `${await text("a.md")}more\n`);
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
      await run.close();
      await clash(before, theirs, ours, false);
      await put(".gitattributes", "*.md conflict-marker-size=5\n");
      merge("newest-base");
      expect(await text("a.md")).toMatch(/^<{5} HEAD$/m);
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
    });

    describe("where both sides moved it, each to another place", () => {
      const both = (): [Files, Files, Files] => {
        const long = (at: string) => `Page\n=======\n${lines(0, "1")}${three().replace("two", at)}`;
        // In this order, or both sides' first commit is the same one, and what they then merge from.
        const moved = (to: string, at: string): Files => [
          [to, long(at)],
          ["c.txt", null],
        ];
        return [[["c.txt", long("two")]], moved("theirs.txt", "theirs"), moved("ours.txt", "ours")];
      };

      it("as the merge left it, one size longer", async () => {
        await clash(...both());
        expect(await text("ours.txt")).toMatch(/^<{8} HEAD:ours\.txt$/m);
        const { mirror, base, merged = "" } = run.clone;
        const to = { branch: "main", commit: merged };
        const { files } = await prClash(mirror, base, to, process.env);
        expect(files.filter(({ left }) => left === undefined).map(({ file }) => file)).toEqual([
          "ours.txt",
          "theirs.txt",
        ]);
        await expect(handedIn()).rejects.toThrow(`ours.txt ${HELD}`);
      });

      it.each([
        ["usual", 8, []],
        ["set", 21, [[".gitattributes", "*.txt conflict-marker-size=20\n"]]],
      ] as [string, number, Files][])(
        "with only the line between the sides left, one longer than %s",
        async (_name, size, more) => {
          const [before, theirs, ours] = both();
          await clash([...before, ...more], theirs, ours);
          const kept = (await text("ours.txt")).replace(/^(?:<{8,}|\|{8,}|>{8,}).*\n/gm, "");
          expect(kept).toMatch(new RegExp(`^={${size}}$`, "m"));
          await rm(join(run.clone.dir, "theirs.txt"));
          await put("ours.txt", kept);
          await expect(handedIn()).rejects.toThrow("ours.txt still holds git's ======= line");
          await put("ours.txt", kept.replace(/^={8,}\n/m, ""));
          await expect(handedIn()).resolves.toBeUndefined();
        },
      );
    });

    it("though only the line between the sides is left", async () => {
      await clash(...sides("a.md"));
      const kept = (await text("a.md")).replace(/^(?:<{7}|\|{7}|>{7}).*\n/gm, "");
      expect(kept).toBe("one\nours\ntwo\n=======\ntheirs\nthree\n");
      await put("a.md", kept);
      await expect(handedIn()).rejects.toThrow("a.md still holds git's ======= line");
    });

    it("but may have headings underlined as long, one more of each side's", async () => {
      const page = (at: string, more = "") => `Page\n=======\n${three().replace("two", at)}${more}`;
      const heading = (name: string) => `${name}\n=======\n`;
      await clash(
        [["a.md", page("two")]],
        [["a.md", page("theirs", heading("Theirs"))]],
        [["a.md", `${heading("Ours")}${page("ours")}`]],
      );
      await put("a.md", `${heading("Ours")}${page("both", heading("Theirs"))}`);
      await expect(handedIn()).resolves.toBeUndefined();
      await put("a.md", `${heading("Ours")}${page("both", heading("Theirs"))}=======\n`);
      await expect(handedIn()).rejects.toThrow("a.md still holds git's ======= line");
    });

    it("though another file that went had such lines of its own", async () => {
      const marker = ">>>>>>> theirs\n";
      const [before, theirs, ours] = sides("a.md");
      await clash([...before, ["gone.md", marker]], theirs, [...ours, ["gone.md", null]]);
      await put("a.md", `one\ntheirs\n${marker}three\n`);
      await expect(handedIn()).rejects.toThrow(`a.md ${HELD}`);
    });

    it("but may be about them, as it was before, moved or not", async () => {
      const about = (at: number, what: string) => `<<<<<<< HEAD\n${lines(at, what)}>>>>>>> main\n`;
      const theirs: Files = [
        ["a.md", about(4, "theirs")],
        ["b.md", about(1, "theirs")],
      ];
      const ours: Files = [
        ["a.md", about(4, "ours")],
        ["b.md", about(8, "ours")],
      ];
      await clash(
        [
          ["a.md", about(4, "5")],
          ["b.md", about(1, "2")],
        ],
        theirs,
        ours,
      );
      await put("a.md", about(4, "both"));
      git("mv", "b.md", "moved.md");
      await expect(handedIn()).resolves.toBeUndefined();
    });
  });

  describe("and that git gave no markers", () => {
    const pic = (what: string) => `\u0000${what}`;
    const PICTURE: [Files, Files, Files] = [
      [["a.png", pic("one")]],
      [["a.png", pic("theirs")]],
      [["a.png", pic("ours")]],
    ];
    const CASES: [string, string, string, [Files, Files, Files]][] = [
      [
        "they deleted it",
        "gone.md",
        "deleted there",
        [[["gone.md", lines(0, "1")]], [["gone.md", null]], [["gone.md", lines(4, "ours")]]],
      ],
      [
        "the run had deleted it",
        "gone.md",
        "deleted here",
        [[["gone.md", lines(0, "1")]], [["gone.md", lines(4, "theirs")]], [["gone.md", null]]],
      ],
      [
        "they made a folder of it",
        "thing~HEAD",
        "deleted there",
        [
          [["thing", lines(0, "1")]],
          [
            ["thing", null],
            ["thing/in.md", "one\n"],
          ],
          [["thing", lines(4, "ours")]],
        ],
      ],
      [
        "the run had made a folder of it",
        "thing~NEWEST",
        "deleted here",
        [
          [["thing", lines(0, "1")]],
          [["thing", lines(4, "theirs")]],
          [
            ["thing", null],
            ["thing/in.md", "one\n"],
          ],
        ],
      ],
      [
        "it is of a kind the repo says not to merge",
        "a.lock",
        "no text",
        [
          [
            [".gitattributes", "*.lock -merge\n"],
            ["a.lock", lines(0, "1")],
          ],
          [["a.lock", lines(0, "theirs")]],
          [["a.lock", lines(0, "ours")]],
        ],
      ],
      ["it is a picture", "a.png", "no text", PICTURE],
    ];

    it.each(CASES)(
      "is named as such, and isn't settled as it was left, but with a reason: %s",
      async (_name, called, left, sides) => {
        await clash(...sides);
        const { mirror, base, merged = "" } = run.clone;
        const file = called.replace("NEWEST", merged);
        expect(existsSync(join(run.clone.dir, file))).toBe(true); // as the clone's own merge names it
        const to = { branch: "main", commit: merged };
        expect((await prClash(mirror, base, to, process.env)).files).toMatchObject([
          { file, left },
        ]);
        await expect(handedIn(`It clashed in ${file}.`)).rejects.toThrow(
          `it didn't settle the clash: ${file} is as the merge left it, and its PR doesn't say why`,
        );
        const tip = git("rev-parse", "HEAD");
        const says = (body: string) =>
          checkSettled(run.clone, tip, { body, before: "" }, process.env);
        const why = `## What changed\n- **Kept** \`${file}\`: ours is newer than theirs.\n`;
        await expect(says(why.replaceAll("*", ""))).resolves.toBeUndefined();
        const bare = `Kept ${file}:\n`;
        await expect(says(bare)).rejects.toThrow(file);
      },
    );

    it.each([
      ["in a comment", (why: string) => `<!--\n${why}\n-->`],
      ["in a comment left open", (why: string) => `<!-- a hint\n${why}`],
      ["in a block of code", (why: string) => `\`\`\`\n${why}\n\`\`\``],
      ["in code by its spaces", (why: string) => `    ${why}`],
      ["in a quote", (why: string) => `> ${why}`],
      ["in two words", () => "Kept a.png: x y"],
      ["that was there before the run", (why: string) => why, "* **Kept** `a.png`: ours is newer"],
    ])("isn't settled by a reason %s", async (_name, written, before = "") => {
      await clash(...PICTURE);
      const body = written("Kept a.png: ours is newer");
      await expect(handedIn(body, before)).rejects.toThrow("its PR doesn't say why");
      const other = `${body}\n- Kept \`a.png\`: theirs was taken by mistake`;
      if (before) await expect(handedIn(other, before)).resolves.toBeUndefined();
    });

    it.each([
      ["can be run", "a.png", () => git("update-index", "--chmod=+x", "a.png")],
      ["has another name", "b.png", () => git("mv", "-f", "a.png", "b.png")],
    ])("isn't settled when all that is new is that it %s", async (_name, as, act) => {
      await clash(...PICTURE);
      git("add", "-A");
      act();
      git("commit", "-qm", "Merge the newest base");
      const tip = await harvest(run.clone, run.attempt, process.env);
      const says = (body: string) =>
        checkSettled(run.clone, tip, { body, before: "" }, process.env);
      const where = as === "a.png" ? "" : `, now as ${as}`;
      await expect(says("")).rejects.toThrow(`a.png is as the merge left it${where}, and its PR`);
      for (const name of ["a.png", as])
        await expect(says(`Kept ${name}: ours is newer`)).resolves.toBeUndefined();
      const { kept } = await settledIn();
      expect(kept).toMatchObject([
        { file: as, title: `a.png was handed in as the merge left it${where}` },
      ]);
    });

    it("is settled when both sides' are there, each whole", async () => {
      await clash(...PICTURE);
      await put("b.png", pic("ours"));
      await put("a.png", pic("theirs"));
      await expect(handedIn()).resolves.toBeUndefined();
    });

    it("is told to the reviewer and the user, with the reason", async () => {
      await clash(...PICTURE);
      const body = "Kept a.png: ours is newer";
      await handedIn(body);
      const { lines: told, kept } = await settledIn(body);
      expect(told).toEqual([
        expect.stringMatching(
          /^a\.png: Changed on main .* Handed in just as the merge left it\. Its agent says why: "ours is newer"\.$/,
        ),
      ]);
      expect(kept).toEqual([
        expect.objectContaining({
          ...{ severity: "nit", file: "a.png", category: "kept-as-left" },
          title: "a.png was handed in as the merge left it",
          body: expect.stringMatching(
            /without what main changed\. Its agent says why: "ours is newer"\.$/,
          ),
        }),
      ]);
    });

    it("is settled once it is another than was left", async () => {
      await clash(...PICTURE);
      await put("a.png", pic("both"));
      await expect(handedIn()).resolves.toBeUndefined();
    });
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

  it("takes a file with more of what was there before than it compares as one with something new", () => {
    const old = (times: number) => `https://me:${"hunter"}2@example.com\n`.repeat(times);
    expect(findNewSecret(old(1000), old(1))).toBeNull();
    expect(findNewSecret(old(1001), old(1001))).toBe("a password in a URL");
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
