import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import type { AddressInfo, Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
import type { Gh } from "../src/gh.ts";
import { startEngine } from "../src/server.ts";
import { findNode } from "../src/try/app.ts";
import { LEFT } from "../src/try/cli.ts";
import { finishedPage } from "../src/try/finished.ts";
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
    expect(await (await e.post(ROUTES.tryStart, { pr: 7, head: HEAD })).json()).toMatchObject({
      ...{ pr: 7, phase: "preparing" },
    });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    expect(JSON.parse(await readFile(log, "utf8"))).toEqual(["--pr", "7", "--head", HEAD]);
    const again = await e.post(ROUTES.tryStart, { pr: 8, head: HEAD });
    expect(again.status).toBe(409);
    expect(await again.text()).toContain("#7 is being tried now");
    expect((await e.post(ROUTES.tryStop)).status).toBe(200);
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("closed"), 10_000);
    expect((await e.post(ROUTES.tryStop)).status).toBe(409);
  });

  it("says in the command's own words why it didn't open", async () => {
    const e = await engine(`console.error("It comes from a fork."); process.exit(1);`);
    await e.post(ROUTES.tryStart, { pr: 7, head: HEAD });
    const failed = { pr: 7, phase: "failed", says: "It comes from a fork." };
    await vi.waitFor(async () => expect(await e.trying()).toEqual(failed), 10_000);
  });

  it("tells one that opened and then stopped by itself from one that didn't open", async () => {
    const e = await engine(`
      console.log("The sample app is open.");
      setTimeout(() => { console.error("The sample app stopped by itself."); process.exitCode = 1; }, 1000);`);
    await e.post(ROUTES.tryStart, { pr: 7, head: HEAD });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    const died = { pr: 7, phase: "died", says: "The sample app stopped by itself." };
    await vi.waitFor(async () => expect(await e.trying()).toEqual(died), 10_000);
    expect((await e.post(ROUTES.tryStart, { pr: 7, head: HEAD })).status).toBe(200); // it is over
  });

  it("doesn't say the copy is gone when deleting it failed", async () => {
    const e = await engine(`
      process.on("SIGTERM", () => { console.error("The copy is still there."); process.exit(1); });
      console.log("The sample app is open."); setInterval(() => {}, 1000);`);
    await e.post(ROUTES.tryStart, { pr: 7, head: HEAD });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    await e.post(ROUTES.tryStop);
    const failed = { pr: 7, phase: "failed", says: "The copy is still there." };
    await vi.waitFor(async () => expect(await e.trying()).toEqual(failed), 10_000);
  });

  it("says that it is closed but something is still running, when that is so", async () => {
    const left = `${LEFT} what it started is still running and couldn't be ended: sleep (12).`;
    const e = await engine(`console.error(${JSON.stringify(left)}); process.exit(1);`);
    await e.post(ROUTES.tryStart, { pr: 7, head: HEAD });
    const said = { pr: 7, phase: "left", says: left };
    await vi.waitFor(async () => expect(await e.trying()).toEqual(said), 10_000);
    expect((await e.post(ROUTES.tryStart, { pr: 7, head: HEAD })).status).toBe(200); // it is over
  });

  it("ends what is open with the engine, and starts nothing after", async () => {
    const e = await engine(opens(join(dir, "log")));
    await e.post(ROUTES.tryStart, { pr: 7, head: HEAD });
    await vi.waitFor(async () => expect((await e.trying())?.phase).toBe("open"), 10_000);
    await tries?.close();
    expect((await e.trying())?.phase).toBe("closed");
    expect((await e.post(ROUTES.tryStart, { pr: 7, head: HEAD })).status).toBe(503);
  });

  it("refuses what isn't a pull request, and says when this engine can't", async () => {
    const e = await engine(null);
    expect((await e.post(ROUTES.tryStart, { pr: "7; rm", head: HEAD })).status).toBe(400);
    for (const head of [undefined, "main", `${HEAD} --page-only`]) {
      expect((await e.post(ROUTES.tryStart, { pr: 7, head })).status).toBe(400);
    }
    expect((await e.post(ROUTES.tryStart, { pr: 7, head: HEAD })).status).toBe(503);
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

  it("has the picture that proves a part, also once it shipped and GitHub deleted it", async () => {
    const world = greenWorld();
    const png = Buffer.from("89504e470d0a1a0a00", "hex");
    const answer = prFakeGh(() => world);
    let downloads = 0;
    const gh: Gh = async (args) => {
      const said = await answer(args);
      if (args[1] === "download") {
        downloads += 1;
        const to = args[args.indexOf("-D") + 1] ?? "";
        for (const file of world.artifact?.files ?? []) await writeFile(join(to, file), png);
      }
      return said;
    };
    const e = await engine(null, gh);
    const read = async () =>
      (await (await e.post(ROUTES.evidence, { pr: 5 })).json()) as EvidencePage;
    const picture = `data:image/png;base64,${png.toString("base64")}`;
    const proof = ({ criteria }: EvidencePage) => criteria.flatMap((one) => one.proof);
    const shot = expect.objectContaining({ kind: "screenshot", ok: true, picture });
    expect(proof(await read())).toContainEqual(shot);
    const [first] = proof(await read());
    expect(first).not.toHaveProperty("picture"); // the test's proof has none
    // Its own copy of a picture serves the next read: only the done check downloads them again.
    const before = downloads;
    expect(proof(await read())).toContainEqual(shot);
    expect(downloads - before).toBe(1);
    const kept = (one: string) => join(dir, "proofs", PR_REPO, one);
    const page = JSON.parse(await readFile(kept("pr-5.json"), "utf8")) as EvidencePage;
    expect(proof(page)).toContainEqual(shot);
    world.artifact = null; // GitHub deleted the pictures, and the ticket shipped
    const shipped = await finishedPage({
      ...{ ticketsFile: join(dir, "conductor.db"), gh, repo: PR_REPO, pr: 5, shipped: true },
      read: () => Promise.reject(new Error("offline")),
    });
    expect(proof(shipped)).toContainEqual(shot);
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
