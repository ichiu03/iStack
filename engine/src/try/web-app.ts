// "Try it" for a repo that is a web app and not iStack: the pull request's version is started in its copy, by
// the script its own package.json names (prove/web-setting.ts), on a free port, and the user opens it in their
// own browser. It runs behind the copy's lock and reaches no port but its own, so neither the network nor
// another program's server, such as the app the user runs for real.
//
// It gets no login. What it has to show comes from the script its repo names to make sample data
// (`"istack": { "seed": … }`), run first, behind the same lock.
import { randomBytes } from "node:crypto";
import { lookup } from "node:dns/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { enginePort } from "../api.ts";
import type { Gh } from "../gh.ts";
import { NotUp } from "../prove/proof.ts";
import { answers, portEnv, Script, seeded, taken, UP_MS } from "../prove/web-script.ts";
import { freePort, SEED, type WebSetting, webSetting } from "../prove/web-setting.ts";
import type { Copy, Opened } from "./app.ts";
import { locked } from "./lock.ts";

type Json = Record<string, Record<string, unknown> | string | undefined> | null;

/** Whether a version with this package.json is of iStack itself, which opens on samples of its own. */
const isIstack = (text: string): boolean => (JSON.parse(text) as Json)?.name === "istack";

/** How the version with this package.json is started; null for iStack's own. Throws what it doesn't say. */
export const webApp = (text: string): WebSetting | null =>
  isIstack(text) ? null : webSetting(text);

/** Whether this package.json says that its repo is a web app, though maybe not all it takes to start it. */
export function saysWeb(text: string): boolean {
  const { scripts, istack } = (JSON.parse(text) as Json) ?? {};
  const starts = Object.keys(scripts ?? {}).some((name) => name === "dev" || name === "start");
  return !isIstack(text) && (starts || istack !== undefined);
}

/** The same, of a pull request's version, asked of GitHub; false when it can't say. */
export async function isWebApp(gh: Gh, repo: string, pr: number): Promise<boolean> {
  try {
    const file = `repos/${repo}/contents/package.json?ref=refs/pull/${pr}/head`;
    const { content } = JSON.parse(await gh(["api", file])) as { content: string };
    return saysWeb(Buffer.from(content, "base64").toString("utf8"));
  } catch {
    return false; // it has none, as a rule
  }
}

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
 * could replace them.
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
  if (await answers(port)) throw taken(port);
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
    const app = run(script);
    await app.up(port, openMs).catch(async (error: Error) => {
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
