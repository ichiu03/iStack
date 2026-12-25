// "Try it" for a repo that is a web app and not iStack: the pull request's version is started in its copy, by
// the script its own package.json names (prove/web-setting.ts), on a free port, and the user opens it in their
// own browser. It runs behind the copy's lock and reaches no port but its own, so neither the network nor
// another program's server, such as the app the user runs for real.
//
// Which lock a version gets is asked of its repo's default branch (isIstack), never of the version, which could
// otherwise pick the wider one. It gets no login. What it has to show comes from the script its repo names to make sample data
// (`"istack": { "seed": … }`), run first, behind the same lock.
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { enginePort } from "../api.ts";
import type { Gh } from "../gh.ts";
import { NotUp } from "../prove/proof.ts";
import { needs, portEnv, Script, seeded, taken, UP_MS } from "../prove/web-script.ts";
import { freePort, SEED, type WebSetting } from "../prove/web-setting.ts";
import type { Copy, Opened } from "./app.ts";
import { isOurs } from "./left.ts";
import { locked } from "./lock.ts";

type Json = Record<string, Record<string, unknown> | string | undefined> | null;

/** The repo's package.json as GitHub has it, on its default branch or at `ref`; null when there is none. */
async function packageJson(gh: Gh, repo: string, ref = ""): Promise<Json> {
  const said = await gh(["api", `repos/${repo}/contents/package.json${ref}`]).catch(
    (error: Error) => {
      if (/\bHTTP 404\b/.test(error.message)) return null;
      throw error;
    },
  );
  if (said === null) return null;
  const { content, encoding } = JSON.parse(said) as { content: string; encoding: string };
  if (encoding !== "base64") throw new Error("GitHub gave no package.json that can be read");
  try {
    return JSON.parse(Buffer.from(content, "base64").toString("utf8")) as Json;
  } catch {
    return null; // it says nothing
  }
}

/**
 * Whether the repo is iStack itself, whose versions open on samples of their own behind a wider lock: only when
 * package.json on its default branch says so. No version can change that answer, and nor can the branch a pull
 * request goes to. Throws when GitHub can't say.
 */
export const isIstack = async (gh: Gh, repo: string): Promise<boolean> => {
  const json = await packageJson(gh, repo).catch((error: Error) => {
    throw new Error(
      `GitHub couldn't say whether ${repo} is iStack itself, so nothing was opened: ${error.message}`,
    );
  });
  return json?.name === "istack";
};

/** Whether a version in another repo says that it is a web app, though maybe not all it takes to start it. */
export async function saysWeb(gh: Gh, repo: string, pr: number): Promise<boolean> {
  const { scripts, istack } = (await packageJson(gh, repo, `?ref=refs/pull/${pr}/head`)) ?? {};
  const starts = Object.keys(scripts ?? {}).some((name) => name === "dev" || name === "start");
  return starts || istack !== undefined;
}

const MAC = process.platform === "darwin";

/** How long this machine may take to say whether it finds a name. */
const FIND_MS = 3000;

/** A web app that is open. */
export interface OpenedWeb extends Opened {
  /** Where the user's browser finds it. */
  address: string;
  /** What the script that made its sample data printed last; null when its repo names none. */
  seeded: string | null;
}

/**
 * Its address: a name of this try's own where this machine finds such names. A browser sends the cookies of
 * `localhost` to whatever is on any port of it, so there it would get those of the user's other apps, and
 * could replace them. Known gap: a cookie that another app of this machine set for all of localhost
 * (`Domain=localhost`) may still reach it, in a browser that allows such a cookie.
 */
export async function addressOf(port: number, find: typeof lookup = lookup): Promise<string> {
  const own = `try-${randomBytes(4).toString("hex")}.localhost`;
  const found = await Promise.race([
    find(own, { all: true }).catch(() => []),
    sleep(FIND_MS, [], { ref: false }),
  ]);
  const here = found.length > 0 && found.every((one) => /^(?:127\.0\.0\.1|::1)$/.test(one.address));
  return `http://${here ? own : "localhost"}:${port}/`;
}

const NO_LOGIN =
  "It gets no login and no real data here, so an app that needs a real account can't be tried.";

/** Why it isn't open, in words that stand by themselves, with the last it printed. */
const why = (error: Error): Error =>
  error instanceof NotUp
    ? new Error(
        `${error.message.replace(/^t/, "T")} ${NO_LOGIN}\nThe last it printed:\n${error.printed}`,
      )
    : error;

/** Starts the app in the copy; resolves once it answers. `signal` ends it, open or not. */
export async function openWeb(
  copy: Copy,
  { script, port: fixed, seed }: WebSetting,
  signal: AbortSignal,
  openMs = UP_MS,
): Promise<OpenedWeb> {
  const port = fixed ?? (await freePort());
  if (port === enginePort(copy.lock.env)) throw new Error(`port ${port} is iStack's own`);
  await needs(port);
  const place = { cwd: copy.root, env: { ...copy.env, ...portEnv(port) } };
  const lock = { ...copy.lock, local: true, only: port };
  const run = (name: string) => {
    signal.throwIfAborted();
    const running = new Script(locked([copy.node, "--run", name], lock), place);
    signal.addEventListener("abort", () => void running.end(), { once: true });
    return running;
  };
  try {
    const made = seed === null ? null : await seeded(run(seed), seed);
    await needs(port); // since: making the data can take a while
    const app = run(script);
    const up = async () => {
      await app.up(port, openMs);
      // Else what answers is some other program, maybe the app as the user runs it for real.
      if (MAC && !(await isOurs(port, app.group, copy.lock.mark))) throw taken(port);
    };
    await up().catch(async (error: Error) => {
      await app.end();
      throw error;
    });
    const closed = app.over.then(async () => {
      await app.end();
      const how = `The app stopped by itself: ${app.ended}.\nThe last it printed:\n${app.last}`;
      if (!signal.aborted) throw new Error(how);
    });
    closed.catch(() => {}); // told to whoever waits for it
    return { closed, address: await addressOf(port), seeded: made };
  } catch (error) {
    throw why(error as Error);
  }
}

/** What it has to show, and what to do when it asks for an account. */
export const dataWords = (hasSeed: boolean): string =>
  hasSeed
    ? "It has only what its repo's own script made up for it. Should it ask you to sign in, use the made-up account, never your own."
    : `It starts empty: its repo names no script that makes sample data. Should it ask you to sign in, it can't be tried without a real account, so don't use yours. Its repo can name a script that makes a made-up one, with ${SEED}.`;
