// Playwright and its headless browser, for proving a change to any repo's web app (engine/src/prove): the repo
// brings neither. Got once, kept beside the ticket store, and used only when it is, byte for byte, what is
// pinned here. A new iStack that pins others gets those and then removes the old. When they can't be had, a
// run goes on without, and its proof says why.
//
// On a GitHub machine the cloud-machine action gets them, as root, before an agent is there:
//
//   node engine/src/conductor/browser.ts <folder>
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { storePath } from "./store.ts";

/** What is fetched: where from, its hash, and what unpacks it into the folder `to`. */
interface Pin {
  url: string;
  hash: `${"sha256" | "sha512"}-${string}`;
}

/** The versions this iStack's own tests run with (package.json): a test keeps the two the same. */
export const PLAYWRIGHT = {
  version: "1.66.0",
  hash: "sha512-VjAtmvoI0E5oNYeas7l4sVNybr2Q0fW67YLQGdXQgYvG4YV2DivtSDRaKnVuJuRYhqE6lBs/Mbq7B0FELupSjA==",
} as const;
/** The Chromium that Playwright drives: 'chromium-headless-shell' in its browsers.json. */
export const CHROMIUM = "160.0.8195.19";
/**
 * That browser for each machine a run may be on, and the hash of its file. Its maker publishes none: these
 * are of what a GitHub machine was sent when the version was pinned.
 */
const SHELLS: Record<string, { kind: string; hash: Pin["hash"] }> = {
  "darwin-arm64": {
    kind: "mac-arm64",
    hash: "sha256-s9P2eTBRZN4VFBrm1H7ndoSuryffGDheDlEWAeOMo9o=",
  },
  "linux-x64": { kind: "linux64", hash: "sha256-CAmSi32J//X7sPE1r9k7lQvo1CYGMe2oP5q3vaI+Xis=" },
};

/** Both, and the folder the browser is in inside its file. */
interface Pins {
  name: string;
  playwright: Pin;
  browser: Pin;
}

/** What to fetch for this machine; throws when there is none for it. */
export function pinsFor(machine = `${process.platform}-${process.arch}`): Pins {
  const shell = SHELLS[machine];
  if (!shell) throw new Error(`there is none for this machine (${machine})`);
  const { version, hash } = PLAYWRIGHT;
  const name = `chrome-headless-shell-${shell.kind}`;
  return {
    name,
    playwright: {
      url: `https://registry.npmjs.org/playwright-core/-/playwright-core-${version}.tgz`,
      hash,
    },
    browser: {
      url: `https://cdn.playwright.dev/builds/cft/${CHROMIUM}/${shell.kind}/${name}.zip`,
      hash: shell.hash,
    },
  };
}

/** The most a download may take: far less than a run, and on a machine whose run waits for it, a moment of one. */
const GET_MS = { beside: 10 * 60_000, before: 80_000 };
export type Get = (url: string) => Promise<Buffer>;

const fromNet =
  (ms: number): Get =>
  async (url) => {
    const answer = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status}`);
    return Buffer.from(await answer.arrayBuffer());
  };

/** The file at a pin's address, once it is the one pinned. */
async function getPinned({ url, hash }: Pin, get: Get): Promise<Buffer> {
  const { host } = new URL(url);
  const bytes = await get(url).catch((error: Error) => {
    const { code } = (error.cause ?? {}) as { code?: string };
    throw new Error(`it couldn't be downloaded from ${host}: ${code ?? error.message}`);
  });
  const [kind = "", wanted] = [hash.slice(0, 6), hash.slice(7)];
  const is = createHash(kind).update(bytes).digest("base64");
  if (is !== wanted) throw new Error(`what ${host} sent isn't the file that is pinned`);
  return bytes;
}

const run = promisify(execFile);

/** Puts both in `to`, whole or not at all: `playwright-core/`, and `browser/` with the program. */
export async function install(
  to: string,
  get = fromNet(GET_MS.beside),
  pins = pinsFor(),
): Promise<void> {
  const part = `${to}.part-${process.pid}`;
  await rm(part, { recursive: true, force: true });
  await mkdir(part, { recursive: true });
  try {
    const [tgz, zip] = [join(part, "playwright.tgz"), join(part, "browser.zip")];
    await writeFile(tgz, await getPinned(pins.playwright, get));
    await writeFile(zip, await getPinned(pins.browser, get));
    await run("tar", ["-xzf", tgz, "-C", part]);
    await run("unzip", ["-q", zip, "-d", part]);
    await rename(join(part, "package"), join(part, "playwright-core"));
    await rename(join(part, pins.name), join(part, "browser"));
    for (const file of [tgz, zip]) await rm(file);
    await rename(part, to);
  } finally {
    await rm(part, { recursive: true, force: true });
  }
}

/** Where they are kept: beside the ticket store, named by both versions. */
export const browserDir = (env: NodeJS.ProcessEnv) =>
  join(dirname(storePath(env)), "browser", `${PLAYWRIGHT.version}-${CHROMIUM}`);

/** An older one goes once nobody has asked for it this long: another engine may still open apps in it. */
const UNASKED_MS = 7 * 24 * 60 * 60_000;

/** Whether a folder there is of no use now: not one another engine asks for, nor one it is filling (install). */
async function isOver(folder: string): Promise<boolean> {
  const filling = /\.part-(\d+)$/.exec(folder)?.[1];
  try {
    if (filling) return !process.kill(Number(filling), 0);
    return (await stat(folder)).mtimeMs < Date.now() - UNASKED_MS;
  } catch {
    return true;
  }
}

/** Those being fetched, by folder: asked for twice, they are fetched once. */
const going = new Map<string, Promise<string>>();

/** Their folder, once they are in it; throws why they can't be had, and tries again the next time it is asked. */
export function getBrowser(env: NodeJS.ProcessEnv, get?: Get): Promise<string> {
  const dir = browserDir(env);
  const got =
    going.get(dir) ??
    (async () => {
      if (!existsSync(dir)) await install(dir, get);
      const now = new Date();
      await utimes(dir, now, now).catch(() => {}); // when it was last asked for
      for (const name of await readdir(dirname(dir))) {
        const old = join(dirname(dir), name);
        if (old !== dir && (await isOver(old)))
          await rm(old, { recursive: true, force: true }).catch(() => {}); // next time
      }
      return dir;
    })().finally(() => going.delete(dir));
  going.set(dir, got);
  return got;
}

/**
 * What tells a run's own commands where the browser is, on a machine where its sandbox may start one: not on
 * a Mac, where the engine starts it (proof-desk.ts). There it is put beforehand, and named by the machine.
 */
export const browserHere = ({ PROVE_BROWSER: dir }: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  dir ? { PROVE_BROWSER: dir } : {};

/** Puts both in `to`, or why they can't be had, which the tool then says (prove/web.ts): a run goes on without. */
export async function installOrSay(
  to: string,
  get = fromNet(GET_MS.before),
  pins?: Pins,
): Promise<void> {
  await install(to, get, pins).catch(async ({ message }: Error) => {
    await mkdir(to, { recursive: true });
    await writeFile(join(to, "why.txt"), message);
    console.log(`::warning::No browser for the agent: ${message}`);
  });
}

if (import.meta.main && process.argv[2]) await installOrSay(process.argv[2]);
