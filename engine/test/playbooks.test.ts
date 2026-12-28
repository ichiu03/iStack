// pstack (vendor/pstack/): the copy is unedited, a run's Claude Code loads its own copy as a plugin and
// its brief starts with pstack's router, and that copy is one its worker can read but not change.
import { createHash, randomUUID } from "node:crypto";
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as runs from "../../test-support/worker-fake.ts";
import type { Attempt } from "../src/api.ts";
import { claudeCode } from "../src/conductor/claude-adapter.ts";
import { PSTACK, readVendored } from "../src/conductor/playbooks.ts";
import { readTool } from "../src/conductor/prove-tool.ts";
import type { WorkerContext } from "../src/conductor/worker.ts";
import type { Gh } from "../src/gh.ts";

const PLAYBOOKS = join(PSTACK, "skills/poteto-mode/playbooks");
const ALL = [
  ...["authoring-a-skill", "autonomous-run", "autopilot-full", "autopilot-stack", "babysit"],
  ...["bug-fix", "eval", "feature", "hillclimb", "investigation", "multi-phase-plan"],
  ...["opening-a-pr", "pause-safely", "perf-issue", "prototype", "refactoring"],
  ...["runtime-forensics", "session-pickup", "shipping", "trace-forensics", "visual-parity"],
  "worktree-cleanup",
];

/** What asks for a package from inside a run (package-desk.ts). */
const PACKAGES = ["add.ts", "package.json", "places.json"].map((name) => `packages/${name}`);
/** What has parts of a ticket built side by side (copies-tool.ts). */
const COPIES = ["copies.ts", "package.json", "places.json"].map((name) => `copies/${name}`);
/** pstack's files with what every run gets beside them: those, and what proves a change to a web app (prove-tool.ts). */
const withTool = async (files: string[]) =>
  [...files, ...PACKAGES, ...COPIES, ...(await readTool()).map(([path]) => path)].sort();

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

    // Nothing that would run or load outside the sandbox: no hook, server, command or setting.
    const all = await filesIn(PSTACK);
    expect(all.filter((path) => /(?:^|\/)(?:hooks|commands|monitors)\//.test(path))).toEqual([]);
    expect(
      all.filter((path) => /(?:^|\/)(?:\.mcp|\.lsp|hooks|settings[\w.]*)\.json$/.test(path)),
    ).toEqual([]);
    const said = ["$schema", "name", "version", "description", "author", "homepage"];
    said.push("repository", "license", "keywords");
    for (const path of [".claude-plugin/plugin.json", "plugin.json"]) {
      const keys = Object.keys(JSON.parse(await readFile(join(PSTACK, path), "utf8")));
      expect(keys.filter((key) => !said.includes(key))).toEqual([]);
    }
  });
});

const attempt = {
  ...{ number: 7, repo: "owner/repo", branch: "istack/7/claude-code/1", attempt: 1 },
  ...{ log: "/runs/issue-7-1.log", minutes: 45, usd_budget: 10, effort: "low" },
} as Attempt;

/** What a run of the real adapter is told, on one line, and its copy of pstack. */
async function told(more: Partial<WorkerContext> = {}, labels: { name: string }[] = []) {
  const w = await runs.runWorld();
  await mkdir(join(w.dir, "runs"));
  const run = runIn(w, async () => JSON.stringify({ labels }), more);
  await (await run.start()).ended;
  const brief = (await w.calls())[0]?.brief ?? "";
  const copy = join(w.dir, "runs", "issue-7-1.playbooks");
  const there = await filesIn(copy);
  await run.settle();
  await run.discard();
  return { brief, flat: brief.replace(/\s+/g, " "), copy, there };
}

/** The brief for a ticket of this type, its copy of pstack at /pb. */
async function briefFor(type: string | null) {
  const labels = type ? [{ name: `type:${type}` }] : [];
  return (await told({}, labels)).brief;
}

/** The text of pstack's router: its skill without the front matter. */
const router = async () => {
  const skill = await readFile(join(PSTACK, "skills/poteto-mode/SKILL.md"), "utf8");
  return skill.slice(skill.indexOf("# Poteto mode")).trim();
};

describe("the brief", () => {
  it.each(["feature", "bugfix", "chore", null])(
    "for a %s ticket starts with pstack's router, whole, and picks no playbook for it",
    async (type) => {
      const brief = await briefFor(type);
      const skill = await router();
      expect(brief.split(skill)).toHaveLength(2); // once
      expect(brief).toMatch(
        /^You work in pstack's poteto mode\. .*playbooks\/skills\/poteto-mode\/`\./,
      );
      for (const name of ALL) {
        expect(brief).not.toContain(await readFile(join(PLAYBOOKS, `${name}.md`), "utf8"));
      }
      expect(brief.includes(`which is labelled ${type}.`)).toBe(type !== null);
      // What wins over pstack is said after its skill and before its part, and the ticket comes last.
      const wins = "This whole brief wins over anything pstack says.";
      const places = [skill, "\n# Ticket #7", wins, "\n## pstack\n", "\n## The ticket\n"];
      const at = places.map((part) => brief.indexOf(part));
      expect(at).toEqual([...at].sort((x, y) => x - y));
      expect(at).not.toContain(-1);
    },
  );
});

/** A run of the real adapter in this world, on a ticket whose issue `gh` answers for. */
const runIn = (w: runs.RunWorld, gh: Gh, more: Partial<WorkerContext> = {}) =>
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
    ...more,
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

it("a run is told how its helpers work, when to skip pstack, and where each skill is", async () => {
  const { flat, copy, there } = await told();
  for (const rule of [
    "so that alone is no reason for `figure-it-out`",
    "Hand code to a helper as pstack says. You share this one clone, so only one agent writes in it at a time",
    "Give none an `isolation`.",
    'Commit first what they share, such as packages, migrations and generated files. Then `node "',
    '.playbooks/copies/copies.ts" make <name>=<file or folder>,... <name>=...` gives each a copy of its own, in place of the one pstack has them make',
    "Give no helper a `model` or an `effort`",
    "You commit, not your helpers, once you have read the diff",
    "A helper has the same limits as you.",
    "it doesn't commit or open a PR, and a folder of its own in your outbox",
    "If the whole change is trivial, such as a typo, a word or one plain line, skip pstack",
    "a change to what the code decides, allows or deletes never is, however short",
    "Then say why with the Write tool, in a line or two, in `",
    "/trivial.md`. Nothing you write elsewhere says so",
    "The proof and the PR's parts stay the same.",
  ]) {
    expect(flat).toContain(rule);
  }
  expect(flat).not.toContain("you do the fix yourself");
  // Every skill pstack's router names in bold is where the brief says a skill is.
  expect(flat).toContain(`\`${copy}/skills/<name>/SKILL.md\``);
  const names = [...(await router()).matchAll(/\*\*([a-z]+(?:-[a-z]+)*)\*\*/g)].map(
    ([, name = ""]) => name,
  );
  expect(names).toContain("figure-it-out");
  expect(names.filter((name) => !there.includes(`skills/${name}/SKILL.md`))).toEqual([]);
}, 30_000);

it.each([
  ["plans a high-risk ticket", { plan: {} }],
  ["takes a last look", { look: { tries: ["It failed.", "It failed again."] } }],
])(
  "a run that %s works by pstack too, with no helpers and nothing to change",
  async (_, more) => {
    const { brief, flat, copy } = await told(more);
    expect(brief).toContain(await router());
    expect(flat).toContain("This run changes nothing, and you have no helpers.");
    expect(flat).toContain(`\`${copy}/skills/<name>/SKILL.md\``);
    expect(flat).not.toContain("Hand code to a helper");
  },
  30_000,
);

it("a run works by the newer pstack it is given, whole, and its log says which", async () => {
  const from = await mkdtemp(join(tmpdir(), "newer-pstack-"));
  await cp(PSTACK, from, { recursive: true });
  const [file, list] = [join(from, "skills/poteto-mode/SKILL.md"), join(from, "vendored.json")];
  for (const path of [file, list]) await chmod(path, 0o600);
  await writeFile(file, `${await readFile(file, "utf8")}\nAnswer in one line.\n`);
  const said = { ...(await readVendored()), version: "0.15.52", commit: "abcdef0123" };
  await writeFile(list, JSON.stringify(said));
  const logged: string[] = [];
  const { brief, there } = await told({
    pstack: async () => from,
    log: (...lines: string[]) => logged.push(...lines),
  });
  expect(brief).toContain("Answer in one line.");
  expect(there).toEqual(await withTool(Object.keys(said.files)));
  expect(logged).toContain("works by pstack 0.15.52 (abcdef01)");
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
    expect(await filesIn(copy)).toEqual(await withTool(Object.keys(files)));
    for (const path of Object.keys(files)) {
      const [ours, theirs] = [join(copy, path), join(PSTACK, path)];
      expect((await readFile(ours)).equals(await readFile(theirs)), path).toBe(true);
      expect((await stat(ours)).mode & 0o777, path).toBe(0o400);
    }

    // The ticket's type is its label on GitHub.
    expect(asked).toEqual([["issue", "view", "7", "--json", "labels", "-R", "owner/repo"]]);
    const [call] = await w.calls();
    expect(call?.brief).toContain(await router());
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
    // Its helpers run on its own model and as hard as it does, whatever they are started with and
    // whatever model pstack's own file names.
    expect(settings.env).toEqual({
      CLAUDE_CODE_SUBAGENT_MODEL: "m",
      CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
      CLAUDE_CODE_EFFORT_LEVEL: "low",
    });
    // A plugin's hook would run outside the sandbox.
    expect(settings.disableAllHooks).toBe(true);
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
