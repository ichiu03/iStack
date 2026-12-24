// A newer pstack in tests (engine/src/pstack/): a pretend repo of Lauren Tan's in a temp folder, which starts
// with the copy iStack ships, and an engine's look at it with a clock, a store and a judge of its own.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RoleTerms } from "../engine/src/api.ts";
import { PSTACK, readPlaybooks, readVendored } from "../engine/src/conductor/playbooks.ts";
import type { RunnerDeps } from "../engine/src/conductor/run.ts";
import { inStore } from "../engine/src/conductor/store.ts";
import { type Copy, keep } from "../engine/src/pstack/copy.ts";
import { pstackHome, pstackInUse, pstackView } from "../engine/src/pstack/in-use.ts";
import type { Judged, JudgeInput } from "../engine/src/pstack/judge.ts";
import { Newest, type NewestDeps } from "../engine/src/pstack/newest.ts";
import { REGISTRY } from "./worker-fake.ts";

const BUILD = "harness/pstack/claude-code";
export const ROUTER = "skills/poteto-mode/SKILL.md";
export const MANIFEST = ".claude-plugin/plugin.json";

const clean = (changed = "The agents write shorter replies"): Judged => ({
  ...{ changed, odd: [], usd: 0.5 },
});

export async function pstackWorld(over: Partial<NewestDeps> = {}) {
  const dir = await mkdtemp(join(tmpdir(), "pstack-world-"));
  const [repo, state] = [join(dir, "upstream"), join(dir, "state")];
  const at = (path: string) => join(repo, BUILD, path);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: repo,
      encoding: "utf8",
    }).trim();
  await mkdir(state, { recursive: true });
  await cp(PSTACK, join(repo, BUILD), { recursive: true });
  await rm(at("vendored.json"));
  git("init", "-q", "-b", "main");
  // As GitHub does.
  for (const what of ["allowFilter", "allowAnySHA1InWant"])
    git("config", `uploadpack.${what}`, "true");
  const push = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "x");
  };
  push();

  const world = {
    now: new Date("2026-12-24T12:00:00Z"),
    /** What the next checks say; one that is an Error is thrown. */
    says: [] as (Judged | Error)[],
    /** What each check was given: git's words on what changed. */
    asked: [] as string[],
    /** What each check ran on. */
    terms: [] as RoleTerms[],
    /** What comes of trying whether Claude Code loads one. */
    loads: null as string | null,
    /** More of the engine's environment. */
    env: {} as NodeJS.ProcessEnv,
  };
  const storeFile = join(state, "conductor.db");
  const settingsFile = join(state, "settings");
  await writeFile(settingsFile, "");
  const deps = {
    ...{ storeFile, settingsFile, registryFile: REGISTRY },
    now: () => world.now,
    get env() {
      return { ...process.env, ...world.env };
    },
  } as unknown as RunnerDeps;
  const judges = async ({ diff, terms }: JudgeInput) => {
    world.asked.push(diff);
    world.terms.push(terms);
    const said = world.says.shift() ?? clean();
    if (said instanceof Error) throw said;
    return said;
  };
  const newest = () =>
    new Newest({
      runner: { deps, owner: async () => ({ pid: process.pid, started: "" }) },
      ...{ url: repo, engineFiles: [], judges, loads: async () => world.loads, ...over },
    });
  const engine = newest();
  return {
    ...{ dir, state, storeFile, settingsFile, world, newest, git },
    /** Has the engine's git be a script, which gets the look's repo in $repo when it is to fetch: null for the real one. */
    async fetches(by: string | null) {
      const bin = join(dir, "bin");
      await mkdir(bin, { recursive: true });
      const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
      const script = `#!/bin/sh
for one; do case "$one" in --git-dir=*) repo="\${one#--git-dir=}";; fetch) fetches=1;; esac; done
[ -z "$fetches" ] || { ${by ?? ":"}
}
exec ${real} "$@"
`;
      await writeFile(join(bin, "git"), script, { mode: 0o755 });
      world.env = by === null ? {} : { PATH: `${bin}:${process.env.PATH}` };
    },
    /** Upstream goes back to what it was that many commits ago, as a commit of its own. */
    undo(commits = 1) {
      git("read-tree", "-u", "--reset", `HEAD~${commits}`);
      push();
    },
    /** Changes files of upstream's pstack (null: takes one away), as a commit of its own. */
    async change(files: Record<string, string | Buffer | null | ((was: string) => string)>) {
      for (const [path, to] of Object.entries(files)) {
        await mkdir(dirname(at(path)), { recursive: true });
        if (to === null) await rm(at(path));
        else {
          const text = typeof to === "function" ? to(await readFile(at(path), "utf8")) : to;
          await writeFile(at(path), text);
        }
      }
      push();
    },
    /** One look, a day after the last. */
    async nextDay(by = engine) {
      world.now = new Date(world.now.getTime() + 24 * 3_600_000 + 1);
      await by.poll();
    },
    /** One look, so many minutes after the last. */
    async later(minutes: number) {
      world.now = new Date(world.now.getTime() + minutes * 60_000);
      await engine.poll();
    },
    /** The folder a run would work by now, and its router. */
    using: async (began?: string) => {
      const from = await pstackInUse(storeFile, began);
      return { from, router: await readFile(join(from, ROUTER), "utf8") };
    },
    view: () => pstackView(storeFile),
    answer: (id: number, outcome: "taken" | "left") =>
      inStore(storeFile, (store) => store.answerUpdate(id, outcome)),
    /** What today has cost: spent, and set aside. */
    today: (hard = 1) => {
      const since = new Date(world.now.getTime() - 12 * 3_600_000).toISOString();
      return inStore(storeFile, (store) => store.spentSince(since, hard));
    },
  };
}

/** Has the engine at `storeFile` work by a newer pstack from here on, whose router ends in `line`; answers its commit. */
export async function takeNewer(
  storeFile: string,
  line: string,
  changed = "It adds a line",
): Promise<string> {
  const { files: ids, commit: shipped } = await readVendored();
  const files: Copy["files"] = new Map();
  for (const [path, was] of await readPlaybooks()) {
    const text = path === ROUTER ? `${was}\n${line}\n` : was;
    const args = ["hash-object", "--stdin"];
    const blob = text === was ? ids[path] : execFileSync("git", args, { input: text }).toString();
    files.set(path, { blob: blob?.trim() ?? "", text });
  }
  const [commit, tree] = ["c", "d"].map((what) =>
    createHash("sha1").update(`${what}${line}`).digest("hex"),
  ) as [string, string];
  const kept = await keep(pstackHome(storeFile), { commit, tree, files });
  const now = new Date().toISOString();
  const row = { tree, commit_id: commit, ...kept, shipped, owner_pid: 1, owner_started: "then" };
  inStore(storeFile, (store) => {
    const id = store.startUpdate({ ...row, started_at: now }, 0);
    store.endUpdate(id, { outcome: "taken", changed, usd: 0, ended_at: now });
  });
  return commit;
}
