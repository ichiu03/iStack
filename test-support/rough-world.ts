// Rough versions in tests: Alfred's fakes and a ticket (problems-world.ts), a `claude` that makes what the
// test says (rough-claude-cli.ts), the skill's `rough.sh` as a call runs it, and the watch that makes what
// was asked for, which looks only when the test says so. Nothing touches ~/.istack or a real repo.
import { execFile } from "node:child_process";
import { mkdir, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { rulesPath } from "../engine/src/alfred/rules.ts";
import { ADAPTERS } from "../engine/src/conductor/workers.ts";
import { Rough, type RoughDeps } from "../engine/src/rough/rough.ts";
import { REPO } from "./alfred-world.ts";
import { problemsWorld } from "./problems-world.ts";
import { callCopy, roughClaude, type Turn } from "./rough-claude.ts";
import { REGISTRY } from "./worker-fake.ts";

const SKILL = resolve(import.meta.dirname, "../.claude/skills/alfred");

export async function roughWorld(turns: Turn[] = [{}], deps: Partial<RoughDeps> = {}) {
  const x = await problemsWorld([]);
  const { w, file, clock, store } = x;
  const claude = await roughClaude(w.dir, w.bin, turns);
  const made: Rough[] = [];
  /** The watch of one engine, this test's own process unless `over` says another. */
  const engine = (over: Partial<RoughDeps> = {}) => {
    const place = { url: w.origin, env: w.env, command: join(w.bin, "claude"), engineFiles: [] };
    const files = { settingsFile: file("settings"), storeFile: file("conductor.db") };
    const rough = new Rough({
      ...{ ...place, ...files, registryFile: REGISTRY, agents: ADAPTERS, repo: REPO },
      gh: async (args, signal) =>
        (await promisify(execFile)(join(w.bin, "gh"), args, { env: w.env, signal })).stdout,
      rulesDir: rulesPath(import.meta.dirname),
      owner: async () => ({ pid: process.pid, started: "" }),
      ...{ sandbox: true, now: () => clock.now, ...deps, ...over },
    });
    made.push(rough);
    return rough;
  };
  const rough = engine();
  await mkdir(file("drafts"), { recursive: true });
  const call = { copy: await callCopy(file("copy"), REPO), port: "1" };
  /** Runs one of the skill's scripts as a call does, in `call.copy`; with iStack closed at port 1. */
  const script = (name: string, args: string[], stdin = "") =>
    new Promise<{ code: number; said: string }>((done) => {
      const env = { ...w.env, ISTACK_SETTINGS: file("settings"), ISTACK_ENGINE_PORT: call.port };
      const how = { env, cwd: call.copy };
      const child = execFile(join(SKILL, name), args, how, (error, out, err) =>
        done({ code: error ? Number(error.code) : 0, said: `${out}${err}`.trim() }),
      );
      child.stdin?.end(stdin);
    });
  const say = (...args: string[]) => script("rough.sh", args);
  /** Asks for one on a call; its id. */
  const ask = async (kind = "--build", title = "The board's list", words = "Wide or narrow?") => {
    const { said } = await script("rough.sh", [kind, title, file("drafts")], words);
    return /rough-[0-9a-f]{8}/.exec(said)?.[0] ?? said;
  };
  /** One look, and all that it started, to its end. */
  const look = async (one = rough) => {
    await one.poll();
    await one.idle();
    await one.poll();
    return one.look().rough;
  };
  return {
    ...{ ...x, claude, engine, rough, call, script, say, ask, look, problemsOf: x.engine },
    row: (id: string) => store((s) => s.rough(id)),
    /** Has the clock go on. */
    later: (ms: number) => {
      clock.now = new Date(clock.now.getTime() + ms);
    },
    kept: (id: string) =>
      readdir(file(join("rough", id)), { recursive: true }).then(
        (names) => names.sort(),
        () => null,
      ),
    async close() {
      await Promise.all(made.map((one) => one.stop()));
      await x.close();
    },
  };
}

export type RoughWorld = Awaited<ReturnType<typeof roughWorld>>;
