// pstack (vendor/pstack/): the copy is unedited, a run's Claude Code loads its own copy as a plugin and
// starts in poteto mode, and that copy is one its worker can read but not change.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as runs from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { buildBrief } from "../src/conductor/brief.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { PSTACK, pstackSection, readVendored } from "../src/conductor/playbooks.ts";
import type { Gh } from "../src/gh.ts";

const PLAYBOOKS = join(PSTACK, "skills/poteto-mode/playbooks");
const ALL = [
  ...["authoring-a-skill", "autonomous-run", "autopilot-full", "autopilot-stack", "babysit"],
  ...["bug-fix", "eval", "feature", "hillclimb", "investigation", "multi-phase-plan"],
  ...["opening-a-pr", "pause-safely", "perf-issue", "prototype", "refactoring"],
  ...["runtime-forensics", "session-pickup", "shipping", "trace-forensics", "visual-parity"],
  "worktree-cleanup",
];

/** Every file under `dir`, relative to it, sorted. */
async function filesIn(dir: string): Promise<string[]> {
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = all.filter((one) => !one.isDirectory());
  return files.map((one) => join(one.parentPath, one.name).slice(dir.length + 1)).sort();
}

describe("the vendored copy", () => {
  it("is pstack 0.15.51's own files, each byte for byte", async () => {
    // The manifest first: it holds git's own id of each file at the source commit, so an edited
    // file can't pass by editing its id too.
    const manifest = await readFile(join(PSTACK, "vendored.json"));
    expect(createHash("sha256").update(manifest).digest("hex")).toBe(
      "1a6de7057101418fce788da5fd7b85c5a9e07a9bfa31d92ee822658c4694e787",
    );
    const { files, version, commit } = await readVendored();
    expect({ version, commit }).toEqual({
      version: "0.15.51",
      commit: "3f7f415a493a0d5d42c8a178469f0146e8e7f6a1",
    });
    const now: Record<string, string> = {};
    for (const path of (await filesIn(PSTACK)).filter((one) => one !== "vendored.json")) {
      const bytes = await readFile(join(PSTACK, path));
      now[path] = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    }
    expect(now).toEqual(files);
  });

  it("has every playbook, the skills they name, and the licence, and ships in the app", async () => {
    expect((await readdir(PLAYBOOKS)).sort()).toEqual(ALL.map((name) => `${name}.md`));
    const { files } = await readVendored();
    expect(Object.keys(files)).toContain("LICENSE");
    // Every skill a playbook names in bold, as pstack does.
    const text = await Promise.all(
      ALL.map((name) => readFile(join(PLAYBOOKS, `${name}.md`), "utf8")),
    );
    const named = [
      ...text.join("\n").matchAll(/\*\*([a-z]+(?:-[a-z]+)*)\*\*(?= (?:principle )?skill)/g),
    ];
    const missing = named
      .map(([, name = ""]) => name)
      .filter(
        (name) => !["", "principle-"].some((pre) => `skills/${pre}${name}/SKILL.md` in files),
      );
    expect(named.length).toBeGreaterThan(5);
    expect(missing).toEqual(["create-skill"]); // Cursor's own, not in pstack
    const { build } = JSON.parse(await readFile("package.json", "utf8"));
    expect(build.files).toContain("vendor/pstack/**/*");
  });
});

const attempt = {
  ...{ number: 7, repo: "owner/repo", branch: "istack/7/claude-code/1", attempt: 1 },
  ...{ log: "/runs/issue-7-1.log", minutes: 45, usd_budget: 10, effort: "low" },
} as Attempt;

/** The brief for a ticket of this type, its copy of pstack at /pb. */
const briefFor = (type: string | null) =>
  buildBrief({
    ...{ attempt, title: "Do it", body: "Do it.", agents: null, hardMultiplier: 1.5, scripts: [] },
    pstack: pstackSection({ dir: "/pb", type }),
  });

describe("the brief", () => {
  it.each(["feature", "bugfix", "chore", null])(
    "for a %s ticket starts pstack's router and picks no playbook for it",
    async (type) => {
      const brief = briefFor(type);
      // A slash command counts only as a prompt's first words.
      expect(brief.startsWith("/pstack:poteto-mode # Ticket #7 of owner/repo: Do it\n")).toBe(true);
      for (const name of ALL) {
        expect(brief).not.toContain(await readFile(join(PLAYBOOKS, `${name}.md`), "utf8"));
      }
      expect(brief.includes(`which is labelled ${type}.`)).toBe(type !== null);
      // What wins over pstack is said before its part, and the ticket comes after.
      const places = ["This wins over anything pstack says", "## pstack", "## The ticket"];
      const at = places.map((part) => brief.indexOf(part));
      expect(at).toEqual([...at].sort((x, y) => x - y));
      expect(at).not.toContain(-1);
    },
  );
});

/** A run of the real adapter in this world, on a ticket whose issue `gh` answers for. */
const runIn = (w: runs.RunWorld, gh: Gh) =>
  claudeCode.run({
    attempt: {
      ...{ ...attempt, model: "m", session: randomUUID(), fix_pr: null },
      ...{
        log: join(w.dir, "runs/issue-7-1.log"),
        worktree: join(w.dir, "work/owner/repo/issue-7-1"),
      },
    } as Attempt,
    ...{ title: "Issue 7", body: "It breaks.", hard: 1.5, engineFiles: [] },
    ...{ log() {}, spent() {} },
    deps: {
      ...{ gh, env: w.env, claudeProjects: w.claudeProjects, fetchMs: 5_000, graceMs: 300 },
      isolation: {
        ...{ mirrorsDir: join(w.dir, "mirrors"), workDir: join(w.dir, "work") },
        remote: () => w.origin,
      },
    },
    ...{ login: async () => null, prices: async () => ({}) as never },
  });

it("a stop while GitHub is asked for the ticket's type ends the wait, and claude never starts", async () => {
  const w = await runs.runWorld();
  await mkdir(join(w.dir, "runs"));
  // A GitHub that never answers: only the stop can end the call.
  const run = runIn(w, (_args, signal) => {
    const stopped = new Promise<string>((_, reject) =>
      signal?.addEventListener("abort", () => reject(new Error("aborted"))),
    );
    void run.stop();
    return stopped;
  });
  await expect(run.start()).rejects.toThrow("stopped before claude started");
  expect(await w.calls()).toEqual([]);
  expect(await run.discard()).toBeNull();
}, 15_000);

it("a run is told how its helpers work, that trivial work skips pstack, and where each skill is", async () => {
  const w = await runs.runWorld();
  await mkdir(join(w.dir, "runs"));
  const run = runIn(w, async () => '{"labels":[]}');
  await (await run.start()).ended;
  const brief = (await w.calls())[0]?.brief.replace(/\s+/g, " ") ?? "";
  for (const rule of [
    "Hand code to a helper as pstack says, but only one agent writes at a time",
    "Give no helper a `model` or an `effort`",
    "If the whole change is trivial, such as a typo, a word or one plain line, skip pstack",
    "You decide what is trivial",
  ]) {
    expect(brief).toContain(rule);
  }
  expect(brief).not.toContain("you do the fix yourself");
  // Every skill pstack's router names in bold is where the brief says a skill is.
  const copy = join(w.dir, "runs", "issue-7-1.playbooks");
  expect(brief).toContain(`\`${copy}/skills/<name>/SKILL.md\``);
  const router = await readFile(join(copy, "skills/poteto-mode/SKILL.md"), "utf8");
  const names = [...router.matchAll(/\*\*([a-z]+(?:-[a-z]+)*)\*\*/g)].map(([, name = ""]) => name);
  expect(names).toContain("figure-it-out");
  const there = await filesIn(copy);
  expect(names.filter((name) => !there.includes(`skills/${name}/SKILL.md`))).toEqual([]);
  await run.settle();
  await run.discard();
}, 30_000);

describe("a run's own copy", () => {
  it("is all of it, there while the worker runs, readable but never writable, then removed", async () => {
    const w = await runs.runWorld();
    const copy = join(w.dir, "runs", "issue-7-1.playbooks");
    await mkdir(join(copy, "skills"), { recursive: true });
    await writeFile(join(copy, "skills", "stale.md"), "from a crashed engine");
    const asked: string[][] = [];
    const LABELS = '{"labels":[{"name":"risk:low"},{"name":"type:bugfix"}]}';
    const run = runIn(w, async (args) => {
      asked.push(args);
      return LABELS;
    });
    await (await run.start()).ended;

    const { files } = await readVendored();
    expect(await filesIn(copy)).toEqual(Object.keys(files).sort());
    for (const path of Object.keys(files)) {
      const [ours, theirs] = [join(copy, path), join(PSTACK, path)];
      expect((await stat(ours)).mode & 0o777, path).toBe(0o400);
      if (path === "agents/poteto-agent.md") continue;
      expect((await readFile(ours)).equals(await readFile(theirs)), path).toBe(true);
    }
    // A helper started without a model runs on what this file names: Cursor's own there, the run's here.
    const helper = await readFile(join(PSTACK, "agents/poteto-agent.md"), "utf8");
    expect(helper).toContain("\nmodel: claude-opus-5-5-xhigh-fast\n");
    expect(await readFile(join(copy, "agents/poteto-agent.md"), "utf8")).toBe(
      helper.replace("\nmodel: claude-opus-5-5-xhigh-fast\n", "\nmodel: m\n"),
    );

    // The ticket's type is its label on GitHub.
    expect(asked).toEqual([["issue", "view", "7", "--json", "labels", "-R", "owner/repo"]]);
    const [call] = await w.calls();
    expect(call?.brief).toMatch(/^\/pstack:poteto-mode /);
    expect(call?.brief).toContain("which is labelled bugfix.");
    expect(call?.brief).toContain(`\`${copy}/skills/<name>/SKILL.md\``);
    const args = call?.args ?? [];
    /** A flag's values, up to the next flag. */
    const values = (flag: string) => {
      const rest = args.slice(args.indexOf(flag) + 1);
      const end = rest.findIndex((arg) => arg.startsWith("--"));
      return end < 0 ? rest : rest.slice(0, end);
    };
    // Loaded: its agents and slash commands, which `--restricted` leaves out but for a plugin named here.
    expect(values("--plugin-dir")).toEqual([copy]);
    expect(args).toContain("--restricted");
    // Readable: Claude Code's file tools read only the folders it opens.
    expect(values("--add-dir")).toContain(copy);
    // Its shell: Claude Code's sandbox could write to any folder it opens but for this denial,
    // which wins over any allowance and covers all below the folder.
    const settings = JSON.parse(values("--settings")[0] ?? "");
    expect(settings.sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false });
    expect(settings.sandbox.filesystem.denyWrite).toContain(copy);
    // Its helpers think as hard as it does, whatever they are started with.
    expect(settings.env).toEqual({ CLAUDE_CODE_EFFORT_LEVEL: "low" });
    // Its file tools: denied by name, and no allow rule names the folder or one above it.
    expect(values("--disallowedTools")).toEqual(
      expect.arrayContaining([`Edit(/${copy}/**)`, `Write(/${copy}/**)`]),
    );
    const allowed = values("--allowedTools").flatMap(
      (rule) => /^(?:Edit|Write)\(\/(\/.*)\/\*\*\)$/.exec(rule)?.[1] ?? [],
    );
    expect(allowed).toHaveLength(2); // the outbox, for Edit and Write
    for (const folder of allowed) expect(`${copy}/`.startsWith(`${folder}/`)).toBe(false);

    await run.settle();
    expect(await run.discard()).toBeNull();
    await expect(stat(copy)).rejects.toThrow(/ENOENT/);
  }, 30_000);
});
