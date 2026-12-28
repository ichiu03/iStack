// The last guard between two repos (engine/src/private-names.ts, and the skill's whose.sh on a call): what is
// to go to one repo and names another that may be private is refused, whichever way it would go.
import { execFileSync, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callCopy } from "../../test-support/rough-claude.ts";
import {
  commitFiles,
  gitIn,
  mergedSince,
  type RunClone,
  runClone,
} from "../../test-support/run-clone.ts";
import { bringBase } from "../src/conductor/clash-run.ts";
import { checkIncoming, harvest, pushIncoming } from "../src/conductor/isolation.ts";
import type { Gh } from "../src/gh.ts";
import { apart, guarded, NAMED } from "../src/private-names.ts";
import { type Repos, readRepos } from "../src/repos.ts";

const [OURS, SECOND, THIRD] = ["octo/demo", "octo/second", "octo/third"];
const REPOS: Repos = {
  own: OURS,
  others: [
    { repo: SECOND, on: true },
    { repo: THIRD, on: false },
  ],
};
/** GitHub, which says how each repo can be read; it can't be asked of one not named here. */
const visible =
  (says: Record<string, string>, calls: string[][] = []): Gh =>
  async (args) => {
    calls.push(args);
    const said = says[args[1]?.replace("repos/", "") ?? ""];
    if (args[3] === ".visibility" && !said) throw new Error("HTTP 404");
    return `${said ?? "done"}\n`;
  };
const PRIVATE = visible({ [OURS]: "public", [SECOND]: "private", [THIRD]: "private" });
const over = (gh: Gh, repos = REPOS) => apart(gh, async () => repos);

/** What names octo/second, in each way it can be written. */
const NAMES = [
  "See octo/second for it.",
  "OCTO/Second",
  "https://github.com/octo/second.git",
  "git@github.com:octo/second",
  "octo/second#12",
  "octo/second.wiki",
  "`octo / second`",
  "octo%2Fsecond",
  "octo%252fsecond",
  String.raw`"octo\/second"`,
  "octo&#47;second",
  "octo&#x2F;second",
  "octo/sec\u200bond",
  "\u001b[32mocto\u001b[0m/second",
  "octo/second, and octo/second-app",
  "https%3A%2F%2Fgithub.com%2Focto%2Fsecond",
  "search?q=repo%3Aocto%2Fsecond",
  String.raw`{"log":"see\nocto/second"}`,
  String.raw`"\u000aocto\u002fsecond"`,
  String.raw`'octo\x2fsecond'`,
  "[32mocto/second",
  "octo//second",
  "`octo`/`second`",
  "<b>octo</b>/<wbr>second",
];
/** What doesn't. */
const OTHERS = [
  "octo/second-app",
  "octo/second_two",
  "octo/seconds",
  "my-octo/second",
  "xocto/second",
  "the second one of octo",
  "octo/demo",
  "octo and/or second",
  "%2Fmocto/second",
];

describe("a name", () => {
  it.each(NAMES)("is found as %j, by the engine", async (text) => {
    expect(await (await over(PRIVATE)(OURS))?.(text)).toBe(NAMED);
  });

  it.each(OTHERS)("is not found in %j, by the engine", async (text) => {
    expect(await (await over(PRIVATE)(OURS))?.(text)).toBeNull();
  });

  it("counts for a repo that is off, and for iStack's own when that may be private", async () => {
    expect(await (await over(PRIVATE)(OURS))?.(`as in ${THIRD}`)).toBe(NAMED);
    const check = await over(visible({ [OURS]: "private" }))(SECOND);
    expect(await check?.(`as in ${OURS}`)).toBe(NAMED);
    expect(await check?.(`as in ${SECOND}`)).toBeNull();
  });

  it("may be said of a repo that GitHub calls public, and of no other", async () => {
    const said = async (visibility: string) =>
      (await over(visible({ [SECOND]: visibility }))(OURS))?.(`as in ${SECOND}`);
    expect(await said("public")).toBeNull();
    for (const other of ["private", "internal", "", "not public"])
      expect(await said(other)).toBe(NAMED);
  });

  it("of the repo it goes to is no other's, though that one's begins it", async () => {
    const repos = { own: "octo/second.js", others: REPOS.others };
    const check = await over(PRIVATE, repos)("octo/second.js");
    expect(await check?.("octo/second.js#4")).toBeNull();
    expect(await check?.("octo/second.js and octo/second")).toBe(NAMED);
  });

  it("is looked for only when there is another repo, and GitHub asked only once it is there", async () => {
    const calls: string[][] = [];
    const gh = visible({ [SECOND]: "private" }, calls);
    expect(await over(gh, { own: OURS, others: [] })(OURS)).toBeNull();
    const check = await over(gh)(OURS);
    await check?.("nothing of it");
    expect(calls).toEqual([]);
    await check?.(SECOND);
    await check?.(SECOND);
    expect(calls).toEqual([["api", `repos/${SECOND}`, "--jq", ".visibility"]]);
  });
});

describe("gh", () => {
  let dir: string;
  let calls: string[][];
  let gh: Gh;
  const file = async (text: string) => {
    const path = join(dir, "body.md");
    await writeFile(path, text);
    return path;
  };
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "istack-names-"));
    calls = [];
    gh = guarded(visible({}, calls), over(PRIVATE));
  });
  const why = new RegExp(`^what gh .+ was to send names ${NAMED}, so nothing was sent to GitHub$`);

  it("sends nothing that names it: pull requests, issues, comments, labels, in whatever way", async () => {
    const path = await file(`Like ${SECOND}.`);
    const to = ["-R", OURS];
    for (const args of [
      ["pr", "create", "--title", "It", "--body-file", path, ...to],
      ["pr", "create", "--title", `As ${SECOND}`, "--body", "", ...to],
      ["pr", "edit", "7", `--body-file=${path}`, ...to],
      ["pr", "merge", "7", "--squash", "--subject", `As ${SECOND}`, ...to],
      ["issue", "edit", "7", "--title", `As ${SECOND}`, ...to],
      ["issue", "edit", "7", "--add-label", SECOND, ...to],
      ["issue", "comment", "7", "--body", `As ${SECOND}`, ...to],
      ["api", `repos/${OURS}/issues/7/comments`, "-f", `body=As ${SECOND}`],
      ["api", `repos/${OURS}/issues/7/comments`, "-F", `body=@${path}`],
      ["api", "-X", "PATCH", `repos/${OURS}/issues/comments/7`, "-f", `body=As ${SECOND}`],
      ["api", "--method=PUT", `repos/${OURS}/contents/a`, "--input", path],
      ["workflow", "run", "it.yml", "-f", `what=${SECOND}`, ...to],
    ])
      await expect(gh(args), args.join(" ")).rejects.toThrow(why);
    expect(calls).toEqual([]);
  });

  it("does the rest as it is asked: what names no other, and every read", async () => {
    const path = await file(`Like ${OURS}.`);
    const all = [
      ["pr", "create", "--title", `As ${OURS}`, "--body-file", path, "-R", OURS],
      ["pr", "create", "--title", `As ${SECOND}`, "--body", "", "-R", SECOND],
      ["api", "--method", "POST", `repos/${SECOND}/issues/7/comments`, "-f", "body=It"],
      ["pr", "view", "7", "-R", SECOND],
      ["issue", "list", "--search", SECOND, "-R", OURS],
      ["api", `repos/${SECOND}/issues/7/comments`],
      ["api", "-X", "GET", "search/issues", "-f", `q=repo:${SECOND}`],
      ["api", "user", "--jq", ".login"],
    ];
    for (const args of all) await expect(gh(args), args.join(" ")).resolves.toBe("done\n");
    expect(calls).toEqual(all);
  });

  it("sends nothing at all while the settings can't be read", async () => {
    const odd = new Error("line 1 of the settings file names no GitHub repo");
    const broken = guarded(
      visible({}, calls),
      apart(PRIVATE, () => Promise.reject(odd)),
    );
    await expect(broken(["pr", "merge", "7", "-R", OURS])).rejects.toThrow(odd.message);
    expect(calls).toEqual([]);
    await expect(broken(["pr", "view", "7", "-R", OURS])).resolves.toBe("done\n");
  });
});

const GIT_HEAVY = 30_000; // as in conductor-isolation.test.ts

describe("a push", () => {
  let run: RunClone;
  beforeEach(async () => {
    run = await runClone(OURS, "istack/7/claude-code/1");
    run.clone.apart = () => over(PRIVATE)(OURS);
  }, GIT_HEAVY);
  afterEach(() => run.close());
  const push = async () => {
    const tip = await harvest(run.clone, run.attempt, process.env);
    await pushIncoming(run.clone, run.attempt, tip, process.env);
  };
  const pushed = () => run.refs().includes(`refs/heads/${run.attempt.branch}`);
  const message = (text: string) =>
    gitIn(run.clone.dir, "commit", "-q", "--allow-empty", "-m", text);

  it.each([
    ["a file", () => commitFiles(run.clone.dir, [["a.md", `As ${SECOND}.\n`]]), "in a.md"],
    [
      "a file it took out again",
      () =>
        commitFiles(run.clone.dir, [
          ["a.md", `As ${SECOND}.\n`],
          ["a.md", "As it.\n"],
        ]),
      "in a.md",
    ],
    [
      "a file's name",
      () => commitFiles(run.clone.dir, [[`docs/${SECOND}/a.md`, "It.\n"]]),
      "in a file name",
    ],
    ["a message", async () => message(`As ${SECOND} has it`), "in a commit message"],
  ] as [string, () => Promise<unknown>, string][])(
    "of commits that name it in %s is refused, saying where and not which repo",
    async (_what, make, where) => {
      await make();
      const why = `its commits name ${NAMED} ${where}, so nothing was pushed`;
      await expect(push()).rejects.toThrow(new Error(why));
      expect(pushed()).toBe(false);
    },
    GIT_HEAVY,
  );

  it(
    "goes through when they name none of the others",
    async () => {
      await commitFiles(run.clone.dir, [["a.md", `As ${OURS}, not octo/second-app.\n`]]);
      await push();
      expect(pushed()).toBe(true);
    },
    GIT_HEAVY,
  );
});

describe("a push that settles a clash", () => {
  it(
    "may keep a name the same file has on GitHub already, and bring none of its own",
    async () => {
      const run = await runClone(OURS, "istack/7/claude-code/1");
      run.clone.apart = () => over(PRIVATE)(OURS);
      const newest = await mergedSince(run, [["a.md", `As ${SECOND}, theirs.\n`]]);
      await commitFiles(run.clone.dir, [["a.md", "ours\n"]]);
      await bringBase(run.clone, newest, process.env);
      const settle = async (files: Record<string, string>) => {
        const { dir } = run.clone;
        spawnSync("git", ["-C", dir, "merge", "-q", "--no-ff", "--no-commit", newest]); // they clash
        for (const [name, text] of Object.entries(files)) await writeFile(join(dir, name), text);
        gitIn(dir, "add", "-A");
        gitIn(dir, "commit", "-qm", "Merge the newest base");
        const tip = await harvest(run.clone, run.attempt, process.env);
        await checkIncoming(run.clone, tip, process.env);
        await pushIncoming(run.clone, run.attempt, tip, process.env);
      };
      const both = `As ${SECOND}, theirs and ours.\n`;
      await expect(settle({ "a.md": both, "b.md": both })).rejects.toThrow(`name ${NAMED} in b.md`);
      gitIn(run.clone.dir, "reset", "-q", "--hard", "HEAD~1");
      await settle({ "a.md": both });
      expect(run.refs()).toContain(`refs/heads/${run.attempt.branch}`);
      await run.close();
    },
    GIT_HEAVY,
  );
});

describe("a call's drafts", () => {
  const SKILL = resolve(import.meta.dirname, "../../.claude/skills/alfred");
  let dir: string;
  let copy: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "istack-names-"));
    copy = await callCopy(join(dir, "copy"), OURS);
    await writeFile(join(dir, "settings"), `repo.${SECOND}=on\nrepo.${THIRD}=off\n`);
    await writeFile(join(dir, "gh"), '#!/bin/sh\necho "$SEEN"\n');
    await chmod(join(dir, "gh"), 0o755);
  });
  /** Whether the skill's own check lets `text` go to the repo the call is in, and what it says. */
  function checked(text: string | Buffer, over: Record<string, string> = {}) {
    const env = {
      ...{ PATH: `${dir}:${process.env.PATH}`, HOME: dir, SEEN: "private" },
      ...{ ISTACK_SETTINGS: join(dir, "settings"), LC_ALL: "C", ...over },
    };
    const check = 'set -euo pipefail; source "$0/whose.sh"; no_other_repo "$1"';
    const args = ["-c", check, SKILL, "01-it.md"];
    const { status, stderr } = spawnSync("bash", args, { cwd: copy, env, input: text });
    return [status, String(stderr).trim()];
  }

  it.each(NAMES)("are refused for %j", (text) => {
    expect(checked(text)).toEqual([
      1,
      `01-it.md names ${SECOND}, another of your repos, which GitHub doesn't show as public. Nothing was filed: take it out first.`,
    ]);
  });

  it.each(OTHERS)("are let through for %j", (text) => {
    expect(checked(text)).toEqual([0, ""]);
  });

  it("are refused too when they hold bytes that are no UTF-8, whatever the locale", () => {
    for (const LC_ALL of ["C", "C.UTF-8"]) {
      const said = checked(Buffer.from(`Caf\xe9: as ${SECOND} has it`, "latin1"), { LC_ALL });
      expect(said).toEqual([1, expect.stringContaining(`names ${SECOND}`)]);
      expect(checked(Buffer.from("Caf\xe9 it is", "latin1"), { LC_ALL })).toEqual([0, ""]);
    }
  });

  it("are refused when they or the settings can't be looked over", async () => {
    await writeFile(
      join(dir, "perl"),
      '#!/bin/sh\ncase "$NAME" in "") exec "$PERL" "$@";; esac\nexit 0\n',
      {
        mode: 0o755,
      },
    );
    const PERL = String(execFileSync("sh", ["-c", "command -v perl"])).trim();
    expect(checked("It.", { PERL })).toEqual([
      1,
      expect.stringContaining("couldn't be looked over"),
    ]);
    await rm(join(dir, "perl"));
    await rm(join(dir, "settings"));
    expect(checked("It.")).toEqual([0, ""]);
    await mkdir(join(dir, "settings"));
    expect(checked("It.")).toEqual([1, expect.stringContaining("settings can't be read")]);
  });

  it.each([
    ...["repo:octo/x=on", "repos.octo/x=on", "repo .octo/x=on", "\ufeffrepo.octo/x=on"],
    ...["repo.octo/x=ON", "REPO.octo/x=on", `repo.${"o".repeat(40)}/x=on`],
    `repo.octo/${"x".repeat(101)}=on`,
  ])(
    "are refused whole for %j in the settings, which is nearly a repo's line, as the engine does",
    async (line) => {
      await writeFile(join(dir, "settings"), `${line}\nvoice=on\n`);
      expect(checked("It.")).toEqual([1, expect.stringContaining("line 1 of the settings file")]);
      await expect(readRepos(join(dir, "settings"), OURS)).rejects.toThrow(
        "line 1 of the settings",
      );
    },
  );

  it("may name a repo that anyone can read, and the one they go to", () => {
    expect(checked(SECOND, { SEEN: "public" })).toEqual([0, ""]);
    execFileSync("git", ["-C", copy, "remote", "set-url", "origin", `git@x:${SECOND}.git`]);
    expect(checked(SECOND)).toEqual([0, ""]);
    expect(checked(THIRD)[0]).toBe(1);
    expect(checked(SECOND, { GH_REPO: OURS })[0]).toBe(1);
  });

  it("are refused whole while the settings can't be read, or the copy is of two of the repos", async () => {
    execFileSync("git", ["-C", copy, "remote", "add", "b", `git@x:${SECOND}.git`]);
    execFileSync("git", ["-C", copy, "remote", "add", "c", `git@x:${THIRD}.git`]);
    expect(checked("It.")).toEqual([1, expect.stringContaining("a copy of two of your repos")]);
    await writeFile(join(dir, "settings"), `voice=on\nrepo.${SECOND}\n`);
    expect(checked("It.")).toEqual([1, expect.stringContaining("line 2 of the settings file")]);
  });

  it("aren't filed by the skill's script, nor said to be ready", async () => {
    // GitHub's word on the repo they go to, which the script asks for before it looks them over.
    const goes = `#!/bin/sh\ncase "$2" in *{owner}*) echo ${OURS} public ;; *) echo "$SEEN" ;; esac\n`;
    await writeFile(join(dir, "gh"), goes);
    const body = "### Risk\nlow\n";
    await writeFile(join(copy, "01-it.md"), `---\ntitle: As ${SECOND}\ntype: docs\n---\n${body}`);
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, SEEN: "private" };
    const { status, stderr } = spawnSync(join(SKILL, "file-drafts.sh"), [copy], {
      ...{ cwd: copy, env: { ...env, ISTACK_SETTINGS: join(dir, "settings") } },
    });
    expect([status, String(stderr)]).toEqual([1, expect.stringContaining(`names ${SECOND}`)]);
  });
});
