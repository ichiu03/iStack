// Trying a pull request from the window: the engine's routes and the program they run (runner.ts), the
// page of a finished ticket and how it is kept (finished.ts), the lock around the code (lock.ts) and
// the node it runs with. The command is a fake one here; e2e/try-it.spec.ts runs the real one.
import { execFile } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  greenWorld,
  HEAD,
  PR_REPO,
  type PrWorld,
  prFakeGh,
  TICKET_BODY,
} from "../../test-support/pr-fake.ts";
import { seedReady } from "../../test-support/window-seed.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { type Board, type EvidencePage, ROUTES, type TryState } from "../src/api.ts";
import { inStore } from "../src/conductor/store.ts";
import { startEngine } from "../src/server.ts";
import { findNode } from "../src/try/app.ts";
import { finishedPage } from "../src/try/finished.ts";
import { lockProfile, lockWords } from "../src/try/lock.ts";
import { Tries } from "../src/try/runner.ts";

let dir = "";
let server: Server | undefined;
let tries: Tries | undefined;
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "istack-try-window-")));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await tries?.close();
  tries = undefined;
  server?.close();
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** An engine whose command to try a pull request is `script`. */
async function engine(script: string | null, gh = prFakeGh(greenWorld)) {
  const command = join(dir, "try.cjs");
  if (script !== null) await writeFile(command, script);
  tries = script === null ? undefined : new Tries({ env: process.env, command });
  server = await startEngine({
    ...{ port: 0, settingsFile: join(dir, "settings"), ledgerFile: join(dir, "ledger.jsonl") },
    ...{ registryFile: REGISTRY, ticketsFile: join(dir, "conductor.db"), build: "test" },
    ...{ gh, repo: PR_REPO, tries },
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const headers = { "content-type": "application/json" };
  return {
    post: (path: string, body: object = {}) =>
      fetch(url + path, { method: "POST", headers, body: JSON.stringify(body) }),
    async trying(): Promise<TryState | undefined> {
      return ((await (await fetch(url + ROUTES.conductorBoard)).json()) as Board).trying;
    },
  };
}

/** Says that the app is open, then waits to be asked to end; `log` gets what it was run with. */
const opens = (log: string) => `
  require("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));
  process.on("SIGTERM", () => { console.log("Closed."); process.exit(0); });
  console.log("Page: /private/page.html\\nBuilding it …\\nThe sample app is open. Close its window.");
  setInterval(() => {}, 1000);`;

describe("trying one from the window", () => {
  it("runs the command on that pull request, one at a time, and closes it when asked", async () => {
    const log = join(dir, "log");
    const e = await engine(opens(log));
    expect(await e.trying()).toBeUndefined();
    expect(await (await e.post(ROUTES.tryStart, { pr: 7 })).json()).toMatchObject({
      ...{ pr: 7, phase: "preparing" },
    });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    expect(JSON.parse(await readFile(log, "utf8"))).toEqual(["--pr", "7"]);
    const again = await e.post(ROUTES.tryStart, { pr: 8 });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("#7 is being tried now");
    expect((await e.post(ROUTES.tryStop)).status).toBe(200);
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("closed"), 10_000);
    expect((await e.post(ROUTES.tryStop)).status).toBe(409);
  });

  it("says in the command's own words why it didn't open", async () => {
    const e = await engine(`console.error("It comes from a fork."); process.exit(1);`);
    await e.post(ROUTES.tryStart, { pr: 7 });
    const failed = { pr: 7, phase: "failed", says: "It comes from a fork." };
    await vi.waitFor(async () => expect(await e.trying()).toEqual(failed), 10_000);
  });

  it("doesn't say the copy is gone when deleting it failed", async () => {
    const e = await engine(`
      process.on("SIGTERM", () => { console.error("The copy is still there."); process.exit(1); });
      console.log("The sample app is open."); setInterval(() => {}, 1000);`);
    await e.post(ROUTES.tryStart, { pr: 7 });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    await e.post(ROUTES.tryStop);
    const failed = { pr: 7, phase: "failed", says: "The copy is still there." };
    await vi.waitFor(async () => expect(await e.trying()).toEqual(failed), 10_000);
  });

  it("ends what is open with the engine, and starts nothing after", async () => {
    const e = await engine(opens(join(dir, "log")));
    await e.post(ROUTES.tryStart, { pr: 7 });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    await tries?.close();
    expect((await e.trying())?.phase).toBe("closed");
    expect((await e.post(ROUTES.tryStart, { pr: 7 })).status).toBe(503);
  });

  it("refuses what isn't a pull request, and says when this engine can't", async () => {
    const e = await engine(null);
    expect((await e.post(ROUTES.tryStart, { pr: "7; rm" })).status).toBe(400);
    expect((await e.post(ROUTES.tryStart, { pr: 7 })).status).toBe(503);
    expect((await e.post(ROUTES.tryStop)).status).toBe(503);
  });
});

describe("a finished ticket's page", () => {
  it("comes with what there is to see", async () => {
    const e = await engine(null);
    const page = (await (await e.post(ROUTES.evidence, { pr: 5 })).json()) as EvidencePage;
    expect(page.criteria).toHaveLength(2);
    expect(page.see?.missing).toBeTruthy();
  });

  it("still shows each part's proof after the ticket shipped, whatever GitHub kept", async () => {
    const world = greenWorld();
    world.pr = { ...world.pr, number: 103, closes: [`${PR_REPO}#3`] };
    const e = await engine(
      null,
      prFakeGh(() => world),
    );
    const file = join(dir, "conductor.db");
    inStore(file, (store) => seedReady(PR_REPO, 3, HEAD, "Make it work")(store, dir));
    const statuses = async () => {
      const page = (await (await e.post(ROUTES.evidence, { pr: 103 })).json()) as EvidencePage;
      return page.criteria.map((one) => one.status);
    };
    world.issues = [{ number: 3, title: "Make it work", body: TICKET_BODY }];
    expect(await statuses()).toEqual(["proven", "proven"]);
    world.artifact = null; // GitHub deletes a run's pictures after a while
    expect(await statuses()).toEqual(["proven", "unproven"]);
    world.artifact = greenWorld().artifact;
    await statuses();
    inStore(file, (store) => store.setState(PR_REPO, 3, "merged", new Date()));
    world.artifact = null;
    expect(await statuses()).toEqual(["proven", "proven"]);
    world.pr.number = 1; // and GitHub can't give the PR at all
    expect(await statuses()).toEqual(["proven", "proven"]);
  });

  /** The page of PR #5 as GitHub (`world`) and what was kept give it. */
  const pageOf = (world: PrWorld, shipped: boolean, read: () => Promise<EvidencePage>) =>
    finishedPage({
      ...{ ticketsFile: join(dir, "conductor.db"), repo: PR_REPO, pr: 5, shipped, read },
      gh: prFakeGh(() => world),
    });
  const evidence = (...statuses: string[]) =>
    ({
      pr: { number: 5, head: "a" },
      criteria: statuses.map((status, i) => ({ id: `C${i + 1}`, status, proof: [] })),
    }) as unknown as EvidencePage;

  it("is kept once the ticket has shipped, when GitHub fails or gives less", async () => {
    const world = greenWorld();
    const whole = evidence("proven", "proven");
    await pageOf(world, false, async () => whole);
    const less = await pageOf(world, true, async () => evidence("proven", "unproven"));
    expect(less).toMatchObject(whole);
    const offline = () => Promise.reject(new Error("offline"));
    expect(await pageOf(world, true, offline)).toMatchObject(whole);
    await expect(pageOf(world, false, offline)).rejects.toThrow("offline"); // it may still change
  });

  it("is GitHub's while the ticket is ready, and for another commit", async () => {
    const world = greenWorld();
    await pageOf(world, false, async () => evidence("proven", "proven"));
    const now = evidence("unproven", "unproven");
    now.pr.head = "b";
    expect(await pageOf(world, true, async () => now)).toMatchObject(now);
    expect(await pageOf(world, false, async () => now)).toMatchObject(now);
  });
});

describe("what the code is kept from", () => {
  it("says in one line whose code runs, where, and what it can't reach", () => {
    expect(lockWords("darwin")).toMatch(
      /code an agent wrote, on this Mac.*can't reach your iStack/,
    );
    expect(lockWords("darwin")).not.toContain("\n");
    expect(lockWords("linux")).toContain("can't lock it away");
  });

  const files = () => ({
    ...{ HOME: join(dir, "home"), ISTACK_SETTINGS: join(dir, "real/settings") },
    ...{ ISTACK_DB: join(dir, "real/conductor.db"), ISTACK_LEDGER: join(dir, "real/ledger") },
  });

  it("names iStack's files and the logins, wherever the environment puts them, and its port", () => {
    const env = { ...files(), ISTACK_ENGINE_PORT: "4555" };
    const profile = lockProfile({ env, dir: join(dir, "copy"), session: "12345678-x" });
    const denied = profile
      .split("\n")
      .find((line) => line.startsWith("(deny file-read* file-write*"));
    const home = ["home/.istack", "home/.ssh", "home/.config/gh", "home/.claude"];
    const real = ["real/settings", "real/conductor.db", "real/conductor.db-wal", "real/ledger"];
    for (const name of [...home, "home/Library/Keychains", ...real]) {
      expect(denied).toContain(`(subpath "${join(dir, name)}")`);
    }
    expect(profile).toContain('(deny network-outbound (remote ip "localhost:4555"))');
    const odd = lockProfile({ env, dir: '/a"b\\c', session: "12345678-x" });
    expect(odd).toContain('(subpath "/a\\"b\\\\c")');
  });

  // Only a Mac has sandbox-exec, so elsewhere nothing here proves the lock itself.
  it.runIf(process.platform === "darwin")("holds on a Mac", async () => {
    // Not in the Mac's temp folders, where the code may write.
    const home = await mkdtemp(join(import.meta.dirname, "../../.istack-lock-test-"));
    const real = createServer((_req, res) => res.end("ok"));
    try {
      const copy = join(dir, "copy");
      for (const folder of [join(home, ".istack"), join(home, ".ssh"), copy]) await mkdir(folder);
      await writeFile(join(home, ".istack/settings"), "voice=on\n");
      await writeFile(join(home, ".ssh/id"), "key");
      real.listen(0, "127.0.0.1");
      await once(real, "listening");
      const { port } = real.address() as AddressInfo;
      const env = { HOME: home, ISTACK_ENGINE_PORT: String(port) };
      const profile = lockProfile({ env, dir: copy, session: "12345678-x" });
      const locked = (...command: string[]) =>
        promisify(execFile)("/usr/bin/sandbox-exec", ["-p", profile, ...command]);
      const write = (file: string) => locked("/bin/sh", "-c", 'echo hi > "$0"', file);
      await write(join(copy, "mine"));
      expect((await locked("/bin/cat", join(copy, "mine"))).stdout).toBe("hi\n");
      await expect(locked("/bin/cat", join(home, ".istack/settings"))).rejects.toThrow();
      await expect(locked("/bin/cat", join(home, ".ssh/id"))).rejects.toThrow();
      await expect(write(join(home, "planted"))).rejects.toThrow();
      expect(existsSync(join(home, "planted"))).toBe(false);
      const url = `http://127.0.0.1:${port}`;
      expect((await promisify(execFile)("/usr/bin/curl", ["-s", url])).stdout).toBe("ok");
      await expect(locked("/usr/bin/curl", "-s", url)).rejects.toThrow();
    } finally {
      real.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("the node that runs it", () => {
  const fake = async (version: string) => {
    const bin = join(dir, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "node"), `#!/bin/sh\necho "${bin}/node ${version}"\n`, {
      mode: 0o755,
    });
    return { PATH: bin };
  };

  it("is this one, but in the packaged app the user's own", async () => {
    expect(await findNode({}, false)).toBe(process.execPath);
    const env = await fake("26.1.0");
    expect(await findNode(env, true)).toBe(join(env.PATH, "node"));
  });

  it("is asked for, in plain words, where there is none or an old one", async () => {
    await expect(findNode({ PATH: dirname(dir) }, true)).rejects.toThrow(/Node 26 .*found none/);
    await expect(findNode(await fake("20.9.0"), true)).rejects.toThrow(
      "the one it found is 20.9.0",
    );
  });
});

it("ships what opens the sample app with the packaged one", async () => {
  const text = await readFile(join(import.meta.dirname, "../../package.json"), "utf8");
  expect(JSON.parse(text).build.files).toContain("test-support/practice.ts");
});
