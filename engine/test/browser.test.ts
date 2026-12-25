// Playwright and its browser, got once for every repo's web app (conductor/browser.ts): only the files that
// are pinned, whole or not at all, and a reason in words when they can't be had. The real ones are got and
// opened in .github/workflows/shown.yml.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { playwrightCore } from "../../test-support/web-world.ts";
import {
  browserDir,
  CHROMIUM,
  type Get,
  getBrowser,
  install,
  installOrSay,
  PLAYWRIGHT,
  pinsFor,
} from "../src/conductor/browser.ts";

let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-browser-test-"));
  env = { ISTACK_DB: join(dir, "conductor.db") };
});

/** Small archives in the shape of the real ones, and the pins of what is in them. */
async function made() {
  const from = join(dir, "from");
  const pins = pinsFor("linux-x64");
  for (const [folder, file] of [
    ["package", "index.mjs"],
    [pins.name, "chrome-headless-shell"],
  ] as const) {
    await mkdir(join(from, folder), { recursive: true });
    await writeFile(join(from, folder, file), `the ${folder}`, { mode: 0o755 });
  }
  execFileSync("tar", ["-czf", "a.tgz", "package"], { cwd: from });
  execFileSync("zip", ["-qr", "a.zip", pins.name], { cwd: from });
  const files = new Map<string, Buffer>();
  const pin = async (url: string, file: string) => {
    const bytes = await readFile(join(from, file));
    files.set(url, bytes);
    return {
      url,
      hash: `sha256-${createHash("sha256").update(bytes).digest("base64")}` as const,
    };
  };
  const all = {
    name: pins.name,
    playwright: await pin(pins.playwright.url, "a.tgz"),
    browser: await pin(pins.browser.url, "a.zip"),
  };
  const get: Get = async (url) => files.get(url) as Buffer;
  return { pins: all, files, get };
}

describe("the versions that are pinned", () => {
  it("are those this repo's own tests run with, by their hashes", () => {
    const lock = readFileSync(join(import.meta.dirname, "../../pnpm-lock.yaml"), "utf8");
    expect(lock).toContain(
      `  playwright-core@${PLAYWRIGHT.version}:\n    resolution: {integrity: ${PLAYWRIGHT.hash}}`,
    );
    const { browsers } = JSON.parse(readFileSync(join(playwrightCore(), "browsers.json"), "utf8"));
    const shell = browsers.find((one: { name: string }) => one.name === "chromium-headless-shell");
    expect(CHROMIUM).toBe(shell.browserVersion);
  });

  it.each(["darwin-arm64", "linux-x64"])("say where %s gets them, and what they must be", (one) => {
    const { playwright, browser } = pinsFor(one);
    expect(new URL(playwright.url).host).toBe("registry.npmjs.org");
    expect(new URL(browser.url).host).toBe("cdn.playwright.dev");
    expect(browser.url).toContain(CHROMIUM);
    const [, kind, hash = ""] = /^(sha256)-(.+)$/.exec(browser.hash) ?? [];
    expect([kind, Buffer.from(hash, "base64").length]).toEqual(["sha256", 32]);
  });

  it("are none for a machine no run is on, which it says", () => {
    expect(() => pinsFor("sunos-sparc")).toThrow("there is none for this machine (sunos-sparc)");
  });
});

describe("what is put on this machine", () => {
  it("is both, unpacked, where the tool looks", async () => {
    const { get, pins } = await made();
    const to = join(dir, "to");
    await install(to, get, pins);
    expect((await readdir(to)).sort()).toEqual(["browser", "playwright-core"]);
    expect(await readFile(join(to, "playwright-core/index.mjs"), "utf8")).toBe("the package");
    execFileSync("test", ["-x", join(to, "browser/chrome-headless-shell")]);
  });

  it.each(["playwright", "browser"] as const)(
    "is nothing when the %s isn't what is pinned",
    async (which) => {
      const { get, pins, files } = await made();
      files.set(pins[which].url, Buffer.from("another"));
      const to = join(dir, "to");
      const host = new URL(pins[which].url).host;
      await expect(install(to, get, pins)).rejects.toThrow(
        `what ${host} sent isn't the file that is pinned`,
      );
      expect((await readdir(dir)).filter((one) => one.startsWith("to"))).toEqual([]);
    },
  );

  it("is why there is none, on a machine that is made ready for one run", async () => {
    const { pins } = await made();
    const to = join(dir, "to");
    await installOrSay(to, () => Promise.reject(new Error("the net is down")), pins);
    expect(await readdir(to)).toEqual(["why.txt"]);
    expect(await readFile(join(to, "why.txt"), "utf8")).toContain("the net is down");
  });

  it("is nothing when it can't be downloaded or kept, and says why", async () => {
    const { get, pins } = await made();
    const offline: Get = () =>
      Promise.reject(new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } }));
    await expect(install(join(dir, "to"), offline, pins)).rejects.toThrow(
      "it couldn't be downloaded from registry.npmjs.org: ENOTFOUND",
    );
    // No folder can be made there, as none can on a full disk.
    await writeFile(join(dir, "file"), "");
    await expect(install(join(dir, "file/to"), get, pins)).rejects.toThrow("ENOTDIR");
    expect((await readdir(dir)).sort()).toEqual(["file", "from"]);
  });
});

describe("what an engine has for its runs", () => {
  const has = async (name: string) => {
    const folder = join(dirname(browserDir(env)), name);
    await mkdir(folder, { recursive: true });
    return folder;
  };

  /** That it was last asked for so many days ago. */
  const asked = (folder: string, days: number) => {
    const at = new Date(Date.now() - days * 24 * 60 * 60_000);
    return utimes(folder, at, at);
  };

  it("is kept beside its tickets, got once, and takes the place of one nobody asked for in a week", async () => {
    const old = await has("1.0.0-1.0");
    await asked(old, 8);
    const now = await has(basename(browserDir(env)));
    const never: Get = () => Promise.reject(new Error("asked again"));
    expect(await getBrowser(env, never)).toBe(now);
    expect(dirname(now)).toBe(join(dir, "browser"));
    expect([existsSync(old), existsSync(now)]).toEqual([false, true]);
  });

  it("leaves an older one that another engine still asks for", async () => {
    const mine = await has(basename(browserDir(env)));
    const theirs = await has("1.0.0-1.0");
    await asked(theirs, 6);
    await asked(mine, 30);
    expect(await getBrowser(env)).toBe(mine);
    expect(existsSync(theirs)).toBe(true);
    // Asked for now, so the other engine leaves this one too.
    expect((await stat(mine)).mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });

  it("leaves alone what another engine is filling", async () => {
    const now = await has(basename(browserDir(env)));
    const filling = await has(`2.0.0-2.0.part-${process.pid}`);
    const crashed = await has("2.0.0-2.0.part-999999999");
    expect(await getBrowser(env)).toBe(now);
    expect([existsSync(filling), existsSync(crashed)]).toEqual([true, false]);
  });

  it("leaves an older one there until the new one is in, and is asked for again the next time", async () => {
    const old = await has("1.0.0-1.0");
    await asked(old, 8);
    let tries = 0;
    const offline: Get = async () => {
      tries += 1;
      throw new Error("offline");
    };
    const both = await Promise.allSettled([getBrowser(env, offline), getBrowser(env, offline)]);
    expect(both.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
    expect([tries, existsSync(old)]).toEqual([1, true]);
    await expect(getBrowser(env, offline)).rejects.toThrow("offline");
    expect(tries).toBe(2);
  });
});
