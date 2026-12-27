// Adds packages for an agent while it works, whose own sandbox shuts out pnpm. It runs a program the engine put
// beside its playbooks (packages/add.ts), which leaves the ask in its outbox and waits for the answer. What it asks
// for is read as data, and done behind a lock (try/add-package.ts). See docs/architecture.md, "New packages".
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { packageRoot } from "../registry.ts";
import {
  addPackages,
  agesOf,
  HalfAdded,
  NotAdded,
  SETTINGS,
  StillRuns,
  wanted,
} from "../try/add-package.ts";
import { endLeft } from "../try/left.ts";
import { Asks } from "./asks.ts";
import { outbox, playbooksDir } from "./claude-worker.ts";
import { orNull, removeAll } from "./delete.ts";
import { type Clone, git, readOutboxFile, SAFE } from "./isolation.ts";
import type { Limits } from "./preinstall.ts";

const PROGRAM = join(packageRoot(import.meta.dirname), "engine/src/packages/add.ts");

/** Where a run's packages are made ready, beside its log: only what is done has got into its clone. */
const addsDir = (log: string) => log.replace(/\.log$/, ".adds");
/** Where its agent leaves its asks, and where the program is, with the answers beside it. */
const asksDir = (log: string) => join(outbox(log), "packages");
const programDir = (log: string) => join(playbooksDir(log), "packages");

/** What a run is told of packages it needs. */
export const howToAdd = (log: string): string =>
  `When the work needs one that isn't there, run \`node ${programDir(log)}/add.ts <name>[@<version>] [--dev] [--in <folder of its package.json>]\`: iStack adds it as \`pnpm add\` would, while you wait, or says why it can't. \`pnpm install\` and \`pnpm add\` themselves can't run in your sandbox.`;

/** How often it looks for an ask, and how long the agent's command waits: Claude Code stops one after two minutes. */
const TIMING = { lookMs: 300, waitMs: 100_000 };
const MOST_ASKS = 40;
const ASK_BYTES = 16 * 1024;

export interface PackagePlaces {
  log: string;
  /** Its clone, and its temp folder (makeTemp). */
  clone: string;
  tmp: string;
  /** Its own environment (runEnv). */
  env: NodeJS.ProcessEnv;
  /** What the settings no agent wrote say of how old a version must be (agesAt). */
  ages: string[];
  say: (line: string) => void;
}

/**
 * What pnpm's settings say of how old a version must be on the default branch: where the run's branch left it, as
 * the run may start from an agent's own work, and as it is now, which that work may have been brought up to.
 */
export async function agesAt(
  { mirror, base, defaultBranch }: Pick<Clone, "mirror" | "base" | "defaultBranch">,
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  const g = (...args: string[]) => git(["-C", mirror, ...SAFE, ...args], env);
  const now = `refs/heads/${defaultBranch}`;
  const left = (await g("merge-base", base, now)).trim();
  const ages = async (at: string) =>
    (await g("ls-tree", "--name-only", at, "--", SETTINGS))
      ? agesOf(await g("show", `${at}:${SETTINGS}`))
      : agesOf(null);
  return Promise.all([left, now].map(ages));
}

/** Adds what a run asks for, one ask after another, from `open` until `close`. */
export class PackageDesk {
  readonly #places: PackagePlaces;
  readonly #timing: typeof TIMING;
  readonly #limits: Limits;
  readonly #asks: Asks;
  /** The real paths from before its agent started, which may put a link in place of either. */
  #real = { dir: "", tmp: "" };
  /** Set once what pnpm had run couldn't be ended. */
  #shut = false;

  constructor(places: PackagePlaces, timing: Partial<typeof TIMING> = {}, limits: Limits = {}) {
    this.#places = places;
    this.#timing = { ...TIMING, ...timing };
    this.#limits = limits;
    const { log, say } = places;
    this.#asks = new Asks({
      ...{ box: outbox(log), asks: asksDir(log), answers: join(programDir(log), "answers"), say },
      lookMs: this.#timing.lookMs,
      answer: (id) => this.#answer(id),
    });
  }

  async open(): Promise<void> {
    const { log, clone, tmp } = this.#places;
    this.#real = { dir: await realpath(clone), tmp: await realpath(tmp) };
    await dropAdds(log); // what a crashed engine left there
    const to = programDir(log);
    const answers = join(to, "answers");
    await mkdir(answers, { recursive: true, mode: 0o700 });
    const places = { asks: asksDir(log), answers, waitMs: this.#timing.waitMs };
    const files = {
      "add.ts": await readFile(PROGRAM, "utf8"),
      "package.json": '{"type":"module"}\n', // else node looks for one further up, where it may not read
      "places.json": JSON.stringify(places),
    };
    for (const [name, text] of Object.entries(files))
      await writeFile(join(to, name), text, { mode: 0o400 });
    this.#asks.start();
  }

  /** Ends what is being done, after a moment when that is being put in the clone, and takes no more. */
  close(): Promise<void> {
    return this.#asks.close();
  }

  async #answer(id: string): Promise<{ ok: boolean; said: string }> {
    const { log, say } = this.#places;
    try {
      const said = await this.#add(id);
      say(`packages: ${said}`);
      return { ok: true, said };
    } catch (error) {
      if (error instanceof StillRuns) this.#shut = true;
      const why = (error as Error).message.split("\n")[0]?.replace(/\.?$/, ".");
      say(`packages: added none: ${why}`);
      if (error instanceof HalfAdded) return { ok: false, said: String(why) };
      const its = error instanceof NotAdded ? "" : ", for a reason of its own";
      return { ok: false, said: `iStack added nothing${its}: ${why} The clone is as it was.` };
    } finally {
      if (!this.#shut)
        await removeAll(addsDir(log), { in: dirname(log) }).catch((error: Error) =>
          say(error.message),
        );
    }
  }

  async #add(id: string): Promise<string> {
    const { log, clone, tmp, env, ages } = this.#places;
    if (this.#shut) throw new NotAdded("something an earlier ask ran couldn't be ended");
    if (this.#asks.count > MOST_ASKS)
      throw new NotAdded(`a run may ask ${MOST_ASKS} times, and this one has`);
    const text = await readOutboxFile(join(asksDir(log), `${id}.json`), ASK_BYTES);
    const ask = wanted(read(text));
    const { dir } = this.#real;
    const now = await Promise.all([clone, tmp].map((one) => realpath(one).catch(() => "")));
    if (now[0] !== dir || now[1] !== this.#real.tmp)
      throw new NotAdded("the clone isn't where it was");
    const at = join(await realpath(dirname(log)), addsDir(log).slice(dirname(log).length + 1));
    return addPackages({ ...this.#real, at, ages }, ask, env, this.#asks.signal, this.#limits);
  }
}

/** The JSON in `text`; null when it isn't any. */
function read(text: string | null): unknown {
  try {
    return JSON.parse(text ?? "");
  } catch {
    return null;
  }
}

/** Deletes where a run's packages are made ready, once whatever still runs there is ended. Throws why it can't. */
export async function dropAdds(log: string): Promise<void> {
  const dir = addsDir(log);
  if (!(await lstat(dir).catch(orNull))) return;
  const left = await endLeft(join(dir, "mark"));
  if (left) throw new Error(left);
  await removeAll(dir, { in: dirname(log) });
}
