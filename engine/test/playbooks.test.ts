// pstack's playbooks (vendor/pstack/): the copy is unedited, each ticket type gets its playbook in
// its brief, and a run's own copy is one its worker can read but not change.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as runs from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { buildBrief } from "../src/conductor/brief.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { PSTACK, playbookSection, readVendored } from "../src/conductor/playbooks.ts";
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
      "f4e63251b61890b881aa4bfa11bf68603fdc8b163cf1c9e85c754df1265d0f49",
    );
    const { files, version, commit } = await readVendored();
    expect({ version, commit }).toEqual({
      version: "0.15.51",
      commit: "aa9d1dfec8a1e0a24e6cd71fb4f85d8ce66e75cb",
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

/** The brief for a ticket of this type, its playbooks at /pb, and the playbooks it holds whole. */
async function briefFor(type: string | null) {
  const brief = buildBrief({
    ...{ attempt, title: "Do it", body: "Do it.", agents: null, hardMultiplier: 1.5, scripts: [] },
    playbook: await playbookSection(type, "/pb"),
  });
  const whole = [];
  for (const name of ALL) {
    if (brief.includes(await readFile(join(PLAYBOOKS, `${name}.md`), "utf8"))) whole.push(name);
  }
  return { brief, whole, lists: brief.split("\n").filter((line) => line.includes("/playbooks/")) };
}

const LARGE = "if the job is large, follow `/pb/skills/figure-it-out/SKILL.md`.";

describe("the brief's playbook", () => {
  it.each([
    ["feature", "feature"],
    ["bugfix", "bug-fix"],
    ["refactor", "refactoring"],
    ["research", "investigation"],
    ["migration", "refactoring"],
  ])("for a %s ticket is %s, whole, with the others on one line", async (type, name) => {
    const { brief, whole, lists } = await briefFor(type);
    expect(whole).toEqual([name]);
    const others = ALL.filter((one) => one !== name).map((one) => `\`${one}.md\``);
    expect(lists).toEqual([
      `The other playbooks, in \`/pb/skills/poteto-mode/playbooks/\`: ${others.join(", ")}.`,
    ]);
    expect(brief).toContain(LARGE);
    // What wins over its steps is said before them, and the ticket comes after.
    const places = ["This wins over any playbook step", "## Playbook", "## The ticket"];
    const at = places.map((part) => brief.indexOf(part));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at).not.toContain(-1);
  });

  it.each(["chore", "docs", "test", "constructor", null])(
    "for a %s ticket is none, only the rules and what a large job follows",
    async (type) => {
      const { brief, whole, lists } = await briefFor(type);
      expect({ whole, lists }).toEqual({ whole: [], lists: [] });
      expect(brief).toContain("Fix the cause, not the symptom.");
      expect(brief).toContain(LARGE);
    },
  );

  it.each([
    ["feature", "poteto-mode/playbooks/feature.md"],
    ["bugfix", "poteto-mode/playbooks/bug-fix.md"],
    ["refactor", "poteto-mode/playbooks/refactoring.md"],
    ["research", "poteto-mode/playbooks/investigation.md"],
    ["chore", "figure-it-out/SKILL.md"],
  ])("for a %s ticket says where each skill it names is", async (type, file) => {
    const { brief } = await briefFor(type);
    const paths = [...brief.matchAll(/`\/pb\/([^`]*<name>[^`]*)`/g)].map(([, path = ""]) => path);
    const { files } = await readVendored();
    const text = await readFile(join(PSTACK, "skills", file), "utf8");
    // pstack names a skill in bold or in code, in lower case with hyphens.
    const names = [...text.matchAll(/\*\*([a-z-]+)\*\*|`([a-z-]+)`/g)].map(
      (m) => m[1] ?? m[2] ?? "",
    );
    expect(names.length).toBeGreaterThan(2);
    const lost = names.filter(
      (name) => !paths.some((path) => path.replace("<name>", name) in files),
    );
    expect(lost).toEqual([]);
  });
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
      expect((await readFile(ours)).equals(await readFile(theirs)), path).toBe(true);
      expect((await stat(ours)).mode & 0o777, path).toBe(0o400);
    }

    // Its playbook, by the ticket's label on GitHub.
    expect(asked).toEqual([["issue", "view", "7", "--json", "labels", "-R", "owner/repo"]]);
    const [call] = await w.calls();
    expect(call?.brief).toContain(await readFile(join(PLAYBOOKS, "bug-fix.md"), "utf8"));
    expect(call?.brief).toContain(`\`${copy}/skills/poteto-mode/playbooks/\``);
    const args = call?.args ?? [];
    /** A flag's values, up to the next flag. */
    const values = (flag: string) => {
      const rest = args.slice(args.indexOf(flag) + 1);
      const end = rest.findIndex((arg) => arg.startsWith("--"));
      return end < 0 ? rest : rest.slice(0, end);
    };
    // Readable: Claude Code's file tools read only the folders it opens.
    expect(values("--add-dir")).toContain(copy);
    // Its shell: Claude Code's sandbox could write to any folder it opens but for this denial,
    // which wins over any allowance and covers all below the folder.
    const settings = JSON.parse(values("--settings")[0] ?? "");
    expect(settings.sandbox).toMatchObject({ enabled: true, allowUnsandboxedCommands: false });
    expect(settings.sandbox.filesystem.denyWrite).toContain(copy);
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
