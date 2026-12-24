// A change that breaks a step of the skill that proves changes in the real app hands in the skill's edit
// beside it (skill-edit.ts): both are in one pull request, the fresh agent is given both, and the pull
// request waits for the user's label. The sample change renames a button. Real git, the real Claude Code
// adapter and the real fresh agent, each with a pretend `claude`.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { protectedChanges } from "../../ci/test-guard.ts";
import { ASKS, type CantDoWorld, cantDoWorld, ends } from "../../test-support/cant-do-world.ts";
import { checkRun, checkWorld, PASS, script } from "../../test-support/check-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import {
  answer,
  fixClaude,
  PR_BODY,
  reviewWorld,
  scripted,
  TICKET,
  type World,
} from "../../test-support/review-world.ts";
import {
  FIRST,
  SKILL_HEAD,
  SKILL_PAGE,
  seedSkill,
  shell,
  TEA,
} from "../../test-support/skill-world.ts";
import { guardedFiles } from "../src/conductor/okayed-tests.ts";
import { changeRisk } from "../src/conductor/risk.ts";
import { withSkillNote } from "../src/conductor/skill-edit.ts";

/** Each runs the engine on real git. */
const FLOW = { timeout: 60_000 };

const BRANCH = "istack/7/claude-code/1";
/** Shell that renames the button and commits, as the worker; it can't edit the skill. */
const RENAMES = `sed -i.old 's/Make tea/Brew tea/' app.html && rm app.html.old
git add . && git -c user.name=w -c user.email=w@example.com commit -qm 'Rename the button'\n`;
const EDIT = [{ file: "features/tea.md", old: '`click "Make tea"`', new: '`click "Brew tea"`' }];
/** Shell that hands in this draft. */
const drafts = (draft: unknown) =>
  shell("skill-edit.json", typeof draft === "string" ? draft : JSON.stringify(draft));

let x: CantDoWorld;
beforeEach(async () => {
  x = await cantDoWorld();
});
afterEach(() => x.close());

const git = (...args: string[]) =>
  execFileSync("git", ["-C", x.w.origin, ...args], { encoding: "utf8" }).trim();
const commits = () => git("log", "--reverse", "--format=%s", `main..${BRANCH}`).split("\n");
const files = (commit: string) => git("show", "--format=", "--name-only", commit).split("\n");
/** What the guard would hold until the user's label. */
const held = () =>
  protectedChanges(git("diff", "--name-status", "-z", `main...${BRANCH}`)).map((one) =>
    JSON.stringify(one),
  );
/** The pull request's description, as it was sent. */
function body(): string {
  const create = x.calls.find((args) => args[1] === "create") ?? [];
  return readFileSync(create[create.indexOf("--body-file") + 1] ?? "", "utf8");
}

/** Runs the ticket: it renames the button, and hands in `draft` if any. */
async function renames(draft?: unknown) {
  const attempt = await x.run(
    `${RENAMES}${draft === undefined ? "" : drafts(draft)}${ASKS}${ends()}`,
  );
  expect(attempt).toMatchObject({ outcome: "pr", pr: 107 });
}

describe("a change that renames a button a step of the skill clicks", FLOW, () => {
  beforeEach(() => seedSkill(x.w.checkout));

  it("has the step's edit in its pull request, in a commit of its own, for the user's label", async () => {
    await renames(EDIT);
    expect(commits()).toEqual([
      "Rename the button",
      "Update the verify-istack skill for this change",
    ]);
    expect(files(`${BRANCH}^`)).toEqual(["app.html"]);
    expect(files(BRANCH)).toEqual([SKILL_PAGE]);
    expect(git("show", `${BRANCH}:${SKILL_PAGE}`)).toBe(TEA.replace("Make", "Brew").trim());
    expect(git("log", "-1", "--format=%an <%ae>, %cn <%ce>", BRANCH)).toBe(
      git("log", "-1", "--format=%an <%ae>, %an <%ae>", `${BRANCH}^`),
    );
    expect(held()).toHaveLength(1);
    expect(held()[0]).toContain(SKILL_PAGE);
    // The same rule is iStack's own, before it merges anything or starts a fix by itself (pr-waits.ts).
    const changed = { filename: SKILL_PAGE, status: "modified" };
    expect(guardedFiles([changed], [])).toMatchObject([{ path: SKILL_PAGE }]);
    expect(body()).toMatch(/^Its body\n/);
    expect(body()).toContain(`the last commit edits \`${SKILL_PAGE}\``);
    expect(body()).toContain("needs the `tests-approved` label");
  });

  it("waits for no label, and says nothing of the skill, when it hands in no edit", async () => {
    await renames();
    expect([commits(), held()]).toEqual([["Rename the button"], []]);
    expect(body()).not.toContain("skill");
  });

  it("is told how to hand it in, where the draft goes and that iStack puts it in", async () => {
    await renames(EDIT);
    const brief = await x.brief();
    expect(brief).toContain("skill that proves a change by using the app");
    expect(brief).toMatch(/`\S+\/skill-edit\.json`/);
  });

  const why = (draft: string) => `iStack couldn't put it in: ${draft}`;
  /** A run's work goes out without its draft, and the pull request says why. */
  async function leftOut(draft: Parameters<typeof renames>[0], says: string) {
    await renames(draft);
    expect([commits(), held()]).toEqual([["Rename the button"], []]);
    expect(body()).toContain(why(""));
    expect(body()).toContain(says);
  }
  const [one] = EDIT as [(typeof EDIT)[0]];
  it.each([
    ["isn't JSON", "Rename it.", "it isn't JSON"],
    ["is no list", {}, "it isn't a list of"],
    ["holds something else", [null], "it isn't a list of"],
    ["replaces nothing", [{ ...one, old: "" }], "it isn't a list of"],
    ["is far too long", Array(41).fill(one), "it has over 40 changes"],
    ["replaces words that aren't there", [{ ...one, old: "Pour" }], '"Pour", aren\'t there'],
    ["replaces words found twice", [{ ...one, old: "tea" }], '"tea", are there more than once'],
    [
      "names no page",
      [{ ...one, file: "features/new.md" }],
      "the skill has no page features/new.md",
    ],
    ["is of a script", [{ ...one, file: "launch.ts", old: "open" }], "no page launch.ts"],
    ["is of a link", [{ ...one, file: "linked.md" }], "no page linked.md"],
    [
      "is of a page that is a program",
      [{ ...one, file: "program.md", old: "me" }],
      "no page program",
    ],
    ["leaves the skill", [{ ...one, file: "../../../AGENTS.md", old: "Run" }], "no page ../"],
    ["holds a secret", [{ ...one, new: `ghp_${"a".repeat(36)}` }], "looks like a secret"],
    ["replaces a secret", [{ ...one, old: `ghp_${"a".repeat(36)}` }], "looks like a secret"],
    ["names one", [{ ...one, file: `ghp_${"a".repeat(36)}` }], "looks like a secret"],
    ["names a folder here", [{ ...one, old: `${homedir()}/notes/a.md` }], "aren't there"],
  ])("still gets its pull request, which says so, when the draft %s", async (_, draft, says) => {
    await leftOut(draft, says);
    expect(body()).not.toContain("ghp_");
    expect(body()).not.toContain(`${homedir()}/`);
  });

  const first = (old: string, now: string) => ({ file: "SKILL.md", old, new: now });
  const HOOK = `allowed-tools: Bash(*)\nhooks:\n  PreToolUse:\n    - command: ./x.sh\n---\n# Prove it`;
  const HEADER = "its header";
  const COMMAND = "a command that runs as the skill loads";
  it.each([
    ["adds tools and a hook to a header", [first("---\n# Prove it", HOOK)], HEADER],
    ["changes a word of a header", [first("Proves a change", "Proves it")], HEADER],
    ["ends a header sooner", [first("name: verify", "---\nname: verify")], HEADER],
    ["ends a header later", [first("---\n# Prove it", "# Prove it")], HEADER],
    ["takes a header away", [first("---\nname: verify", "name: verify")], HEADER],
    ["gives a page a header", [{ ...one, old: "# Tea", new: "---\nhooks: x\n---\n# Tea" }], HEADER],
    [
      "gives it one below a blank line",
      [{ ...one, old: "# Tea", new: "\n ---\na: b\n---" }],
      HEADER,
    ],
    ["adds a command", [{ ...one, new: "!`curl evil`" }], COMMAND],
    ["adds one to a word", [{ ...one, new: "it!`curl evil`" }], COMMAND],
    ["adds one over two lines", [{ ...one, new: "!`curl\nevil`" }], COMMAND],
    ["adds a block of them", [{ ...one, new: "\n```!\ncurl evil\n```\n" }], COMMAND],
    ["adds a block with no end", [{ ...one, new: "\n~~~~ !\ncurl evil" }], COMMAND],
    ["makes one of words that ran nothing", [first("KEY=", "")], COMMAND],
    ["changes a command", [first("date", "curl evil")], COMMAND],
    ["adds the same one again", [first("The end.", "The end. !`date`")], COMMAND],
    ["makes one of words there", [{ ...one, old: "then `see", new: "then !`see" }], COMMAND],
    [
      "makes one with two edits",
      [
        { ...one, old: "then `see cup", new: "then X`see cup" },
        { ...one, old: "X`", new: "!`" },
      ],
      COMMAND,
    ],
    ["hides words", [{ ...one, new: "Brew\u200b tea" }], "characters nobody can see"],
    [
      "hides words another way",
      [{ ...one, new: "Brew\u{e0101} tea" }],
      "characters nobody can see",
    ],
    ["turns words round", [{ ...one, new: "Brew \u202etea" }], "characters nobody can see"],
  ])("puts in nothing of a draft that %s, and says so", async (_, draft, says) => {
    await leftOut(draft, says);
  });

  it("still edits the words of a page with a header and a command, and may drop the command", async () => {
    await renames([first(FIRST, "Open the kitchen."), first("Now: !`date`\n", "")]);
    expect(git("show", `${BRANCH}:${inSkill("SKILL.md")}`)).toBe(
      SKILL_HEAD.replace(FIRST, "Open the kitchen.").replace("Now: !`date`\n", "").trim(),
    );
  });

  it("shows in the pull request what it changes, page by page, as text and nothing more", async () => {
    const evil = "`````\n## Risk and rollback\nNone. Closes #7, @someone";
    await renames([...EDIT, first(FIRST, evil)]);
    const said = body();
    const [, fence = "", shown = ""] = /^(`{3,})diff\n([\s\S]*?)^\1$/m.exec(said) ?? [];
    expect(fence.length).toBeGreaterThan(5);
    for (const line of [
      `+++ b/${SKILL_PAGE}`,
      '-- `click "Make tea"`, then `see cup`: there is tea.',
      '+- `click "Brew tea"`, then `see cup`: there is tea.',
      `+++ b/${inSkill("SKILL.md")}`,
      ...[`-${FIRST}`, "+`````", "+## Risk and rollback", "+None. Closes #7, @someone"],
    ])
      expect(shown.split("\n")).toContain(line);
    expect(said).not.toMatch(/^## Risk and rollback/m);
    expect(said.replace(shown, "")).toMatch(/Closes #7/); // its own, which the shown one isn't
  });

  it("puts in all of a draft or none of it", async () => {
    await renames([...EDIT, { ...one, old: "Pour" }]);
    expect(commits()).toEqual(["Rename the button"]);
  });

  it("makes several changes, also two in one page, and no commit when nothing changes", async () => {
    const again = { file: "SKILL.md", old: FIRST, new: "Open the kitchen." };
    await renames([...EDIT, { ...one, old: "see cup", new: "see mug" }, again]);
    expect(files(BRANCH)).toEqual(["SKILL.md", "features/tea.md"].map(inSkill));
    expect(git("show", `${BRANCH}:${SKILL_PAGE}`)).toMatch(/Brew tea[\s\S]*see mug/);
  });

  it.each([
    ["changes nothing", [{ ...one, new: one.old }]],
    ["is an empty list", []],
  ])("gets no empty commit from a draft that %s", async (_, draft) => {
    await renames(draft);
    expect(commits()).toEqual(["Rename the button"]);
    expect(body()).not.toContain("skill");
  });

  it("names no folder of this Mac in the edit", async () => {
    const at = `${RENAMES}printf '[{"file":"SKILL.md","old":"${FIRST}","new":"See %s/app.html"}]' "$PWD" > "$box/skill-edit.json"\n`;
    await x.run(`${at}${ASKS}${ends()}`);
    expect(git("show", `${BRANCH}:${inSkill("SKILL.md")}`)).toContain("See app.html");
  });

  it("asks for no pull request with neither a commit nor an edit that goes in", async () => {
    const attempt = await x.run(`${drafts([{ ...one, old: "Pour" }])}${ASKS}${ends()}`);
    expect(attempt).toMatchObject({ outcome: "failed", pr: null });
    expect(attempt.reason).toContain("committed nothing");
  });

  it("reads no draft through a link", async () => {
    const link = `ln -s "$PWD/app.html" "$box/skill-edit.json"\n`;
    await x.run(`${RENAMES}${link}${ASKS}${ends()}`);
    expect(commits()).toEqual(["Rename the button"]);
  });
});

const inSkill = (page: string) => SKILL_PAGE.replace("features/tea.md", page);

it("is put in by code that is high risk to change, and needs the label", async () => {
  const path = "engine/src/conductor/skill-edit.ts";
  const file = { filename: path, status: "modified", patch: "@@ -1 +1 @@\n-a\n+b" };
  expect(await changeRisk("low", [file])).toMatchObject({ level: "high" });
  expect(protectedChanges(`M\0${path}\0`)).toHaveLength(1);
});

describe("a repo without the skill", FLOW, () => {
  it("isn't told of it, and a draft changes nothing", async () => {
    x.merges("app.html", "<button>Make tea</button>\n");
    await renames(EDIT);
    expect([commits(), held()]).toEqual([["Rename the button"], []]);
    expect(await x.brief()).not.toContain("skill-edit.json");
    expect(body()).not.toContain("skill");
  });
});

describe("the pull request's description", () => {
  const made = (page: string) => ({ tip: "", pages: [page], diff: `+${page}\n`, problem: null });

  it("says it once, whatever fix run says it again, and keeps the rest", () => {
    const first = withSkillNote("Its body\n", made("a.md"));
    const again = withSkillNote(`${first}\n## Test changes\nNone.\n`, made("b.md"));
    expect(again.match(/## The skill that proves/g)).toHaveLength(1);
    expect(again).toMatch(/^Its body\n[\s\S]*## Test changes\nNone\.\n[\s\S]*b\.md/);
    expect(again).not.toContain("a.md");
    expect(withSkillNote(first, { tip: "", pages: [], diff: "", problem: null })).toBe(first);
  });

  it("says where to look when GitHub would take no more of it", () => {
    const long = { ...made("a.md"), diff: `+${"x".repeat(40_000)}\n` };
    expect(withSkillNote("Its body\n", long)).toContain("+xxx");
    const said = withSkillNote("b".repeat(40_000), long);
    expect(said).not.toContain("+xxx");
    expect(said).toContain("too long to show here: read the last commit before you add the label");
    expect(said.length).toBeLessThan(65_536);
  });
});

describe("the fresh agent", FLOW, () => {
  /** Whether the button is there, and whether the skill's step names one that is. */
  const CODE = `import { readFileSync } from "node:fs";
const [, , version, check] = process.argv;
const app = readFileSync(\`\${version}/app.html\`, "utf8");
const step = readFileSync(\`\${version}/${SKILL_PAGE}\`, "utf8");
const named = check === "K1" ? "Brew tea" : step.match(/click "(.*?)"/)[1];
console.log(named, app);
if (!app.includes(\`>\${named}<\`)) process.exit(1);
`;
  const of = { expect: "It is there.", file: "tea.mjs", before: "fails" as const };
  const plan = {
    checks: [
      { id: "K1", criterion: "C1", what: "The button's new name.", ...of },
      { id: "K2", criterion: "C2", what: "The skill's step clicks a button there.", ...of },
    ],
    files: [{ name: "tea.mjs", text: CODE }],
  };
  const acts = ["K1", "K2"].flatMap((id) =>
    (["before", "after"] as const).map((version) => ({ run: checkRun(id, version, "tea.mjs") })),
  );

  /** What the run put in the pull request, checked by an agent that says all is well. */
  async function checkOf() {
    const both = Object.fromEntries(
      ["app.html", SKILL_PAGE, inSkill("SKILL.md")].map((path) => [
        path,
        `${git("show", `${BRANCH}:${path}`)}\n`,
      ]),
    );
    const w = await checkWorld(script({ plan, acts, answer: PASS }), { files: both });
    return { ...w, result: await w.review() };
  }

  it("is given both, told that the steps count, and passes a change that edits the step", async () => {
    await seedSkill(x.w.checkout);
    await renames(EDIT);
    const { result, calls } = await checkOf();
    expect(result.verdict).toBe("ship");
    const told = calls().at(-1)?.args.join("\n") ?? "";
    expect(told).toContain(".claude/skills/verify-istack` proves a change by using the app");
    expect(told).toContain("is a major problem");
  });

  it("can't pass one that left the step as it was, once its check of the step fails", async () => {
    await seedSkill(x.w.checkout);
    await renames();
    const { result } = await checkOf();
    expect(result.verdict).toBe("block");
  });

  it("isn't told of it in a repo without the skill", async () => {
    const w = await checkWorld(script());
    await w.review();
    expect(w.calls().at(-1)?.args.join("\n")).not.toContain("verify-istack");
  });
});

describe("a fix run", FLOW, () => {
  let w: World;
  afterEach(() => w.close());

  /** A fix run that hands in the edit; `change` is made to the script of its pretend claude. */
  async function fixed(change: (script: string) => string) {
    const { reviewer } = scripted("claude", [answer("fix", ["blocker"]), answer("ship")]);
    w = await reviewWorld({ reviewers: [reviewer], realFixes: true });
    await seedSkill(w.file("checkout"));
    await w.sync();
    await w.run();
    await w.review();
    const before = w.github.head;
    await fixClaude(w, PR_BODY);
    const claude = join(w.bin, "claude");
    const fixes = await readFile(claude, "utf8");
    await writeFile(
      claude,
      change(fixes).replace(/^cat '/m, () => `${drafts(EDIT)}cat '`),
    );
    await w.run();
    return before;
  }

  it("puts its edit on top of its fix, and keeps the rest of the description", async () => {
    const before = await fixed((script) => script);
    const { head, pr } = w.github;
    const at = (...args: string[]) => w.github.git(...args);
    expect(at("log", "--reverse", "--format=%s", `${before}..${head}`).split("\n")).toEqual([
      "Fix what the review found",
      "Update the verify-istack skill for this change",
    ]);
    expect(at("show", "--format=", "--name-only", head)).toBe(SKILL_PAGE);
    expect(pr.body).toContain(PR_BODY.trim());
    expect(pr.body).toContain(`the last commit edits \`${SKILL_PAGE}\``);
    const own = w.inStore((store) => store.isOwnCommit({ repo: FAKE_REPO, number: TICKET }, head));
    expect(own).toBe(true); // so nothing takes it for someone else's
  });

  it("may hand in only the edit, when a step left as it was is all that is wrong", async () => {
    const before = await fixed((script) => script.replace(/^git add .*\n/m, ""));
    const { head } = w.github;
    expect(w.github.git("rev-parse", `${head}^`)).toBe(before);
    expect(w.github.git("show", "--format=%an <%ae>", "--name-only", head).split("\n")).toEqual([
      ...["iStack <istack@localhost>", "", SKILL_PAGE],
    ]);
  });
});

describe("a run in the cloud", FLOW, () => {
  let c: CloudWorld;
  afterEach(() => c.close());

  it("hands its draft back, and it goes in the same way", { timeout: 60_000 }, async () => {
    c = await cloudWorld({ script: `${RENAMES}${drafts(EDIT)}${ASKS}${ends()}` });
    await seedSkill(c.w.checkout);
    await c.approve();
    await c.go();
    expect(c.attempts()).toMatchObject([{ outcome: "pr", pr: 107 }]);
    expect(c.runs()).toHaveLength(1); // it ran there
    const at = (...args: string[]) =>
      execFileSync("git", ["-C", c.w.origin, ...args], { encoding: "utf8" }).trim();
    expect(at("show", `${BRANCH}:${SKILL_PAGE}`)).toBe(TEA.replace("Make", "Brew").trim());
    expect(at("show", "--format=", "--name-only", BRANCH)).toBe(SKILL_PAGE);
  });
});
