// One ticket, #7, that may run on the pretend GitHub's machines (cloud-github.ts) or on this one: the
// one-owner world, whose engines here have the cloud switched on. A run there is the real job in
// another process with the same fake `claude`, or one that does what a test's shell script says.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { approve, waitingOn } from "../engine/src/conductor/approval.ts";
import { unpack } from "../engine/src/conductor/cloud-parcel.ts";
import type { CloudInputs, CloudResult } from "../engine/src/conductor/cloud-result.ts";
import { newKeys, open, seal } from "../engine/src/conductor/cloud-seal.ts";
import { routeTickets, routingInput } from "../engine/src/conductor/route.ts";
import { Runner, type RunnerDeps } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import { openStore } from "../engine/src/conductor/store.ts";
import { syncTickets } from "../engine/src/conductor/sync.ts";
import type { Gh } from "../engine/src/gh.ts";
import { KEY } from "./cant-do-world.ts";
import type { EngineIn } from "./cloud-engine.ts";
import {
  busyFile,
  type CloudHub,
  cloudGithub,
  deafFile,
  endRuns,
  type HubRun,
  hubRuns,
  keyFile,
  logFile,
  sealedFile,
  sendsFile,
  unlistedFile,
} from "./cloud-github.ts";
import { CLOUD_TIMING } from "./cloud-timing.ts";
import type { Act, Change } from "./fake-resuming-claude.ts";
import { FAKE_REPO, world as githubWorld, issue } from "./github-fake.ts";
import { filesUnder, oneOwnerWorld } from "./one-owner-world.ts";
import { DOCS_TICKET, fakeRunGh, REGISTRY, type RunIssue } from "./worker-fake.ts";

const PRICES = join(import.meta.dirname, "..", ".istack", "prices.yaml");

export { CLOUD_TIMING };

/** Shell that finds the outbox, `$box`, and has git know who commits, before a test's own. */
const agentOf = (script: string) => `#!/bin/sh
brief=$(cat)
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
commit() { git add . && git -c user.name=w -c user.email=w@example.com commit -qm "$1"; }
${script}
`;

/** What gh fails with when GitHub answers this. */
export const ghFails = (stderr: string) =>
  Object.assign(new Error("Command failed: gh"), { stderr });

/** A file on its way in (writePrivate), which may be gone by the time it is read. */
const isPartial = (path: string) => basename(path).startsWith(".");

/** Whether a call asks GitHub for a run. */
export const isAsk = (args: string[]) => args.some((arg) => arg.endsWith("/dispatches"));

/** `script` is what the agent does, wherever it runs; else the fake claude does `plan`. */
export async function cloudWorld({
  script,
  plan = [],
  sends,
}: {
  script?: string;
  plan?: (Act | Change)[];
  /** How often, in seconds, its machines send what is saved on the way; never without it. */
  sends?: { every: number; soon: number };
} = {}) {
  const world = await oneOwnerWorld(...plan);
  const { w, file } = world;
  const agent = join(w.bin, "claude");
  if (script !== undefined) writeFileSync(agent, agentOf(script), { mode: 0o755 });
  else {
    const own = readFileSync(agent, "utf8").replace(
      "\n",
      `\nexport CLAUDE_CONFIG_DIR="\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"\n`,
    );
    writeFileSync(agent, own, { mode: 0o755 });
  }
  const hub: CloudHub = { dir: file("hub"), origin: w.origin, agent };
  mkdirSync(hub.dir);
  if (sends) writeFileSync(sendsFile(hub), JSON.stringify(sends));
  const { publicKey, privateKey } = newKeys();
  writeFileSync(keyFile(hub), privateKey);
  writeFileSync(file("settings"), `cloud=on\ncloud_key=${publicKey}\n`);
  const faults = {
    /** Goes before each call: throws to make it fail, as gh would. */
    before: async (_args: string[]) => {},
    /** Goes after one that worked: throws to lose GitHub's answer. */
    after: async (_args: string[]) => {},
  };
  const calls: string[][] = [];
  /** The issues of other tickets, once `others` has made them. */
  const more: RunIssue[] = [];
  const rest = fakeRunGh(() => githubWorld(world.github.issue, ...more), w.prsFile);
  const answer = cloudGithub(hub, rest);
  const gh: Gh = async (args, signal) => {
    calls.push(args);
    await faults.before(args);
    const said = await answer(args, signal);
    await faults.after(args);
    return said;
  };
  const engines: { runner: Runner; starts: Starts }[] = [];
  /** An engine with the cloud. */
  const engine = (over: Partial<RunnerDeps> = {}) => {
    const { deps } = world.runner;
    const cloud = { ...CLOUD_TIMING, ...(sends && { sentMs: 30 }) };
    const timing = { ...(deps.timing as NonNullable<typeof deps.timing>), cloud };
    const runner = new Runner({ ...deps, gh, timing, ...over });
    const places = { workDir: file("work"), runsDir: file("runs") };
    const made = { runner, starts: new Starts({ runner, places, repo: FAKE_REPO }) };
    engines.push(made);
    return made;
  };
  const one = engine();
  const runs = () => hubRuns(hub);
  return {
    ...world,
    ...{ hub, faults, engine, runs, ghCalls: calls, runner: one.runner, starts: one.starts },
    /** An engine with other waits of the cloud's. */
    timed(more: Partial<typeof CLOUD_TIMING>) {
      const { timing } = one.runner.deps;
      const cloud = { ...CLOUD_TIMING, ...more };
      return engine({ timing: { ...(timing as NonNullable<typeof timing>), cloud } });
    },
    /** What is due a while later, each run to its end. */
    async go(times = 1, { runner, starts } = one) {
      for (let i = 0; i < times; i++) {
        world.pass(60_000);
        await starts.poll();
        await starts.idle();
        await runner.idle();
      }
    },
    /** Has another engine start what is due, and end at a step of it (cloud-engine.ts). */
    engineThat(
      ...[how, when, call, more = {}]: [
        ...[EngineIn["ends"]["how"], EngineIn["ends"]["when"], string],
        Pick<EngineIn, "clashes">?,
      ]
    ) {
      world.pass(60_000);
      const { prices: _, isolation, now: __, gh: ___, ...deps } = one.runner.deps;
      const given: EngineIn = {
        ...{ deps, hub, prsFile: w.prsFile, pricesFile: PRICES, issue: world.github.issue },
        ...{ mirrorsDir: isolation.mirrorsDir, now: world.clock.now.toISOString() },
        places: { workDir: file("work"), runsDir: file("runs") },
        ...{ ends: { how, when, call }, ...more },
      };
      const script = join(import.meta.dirname, "cloud-engine.ts");
      const engine = spawnSync(process.execPath, [script, JSON.stringify(given)], {
        stdio: ["ignore", "inherit", "inherit"],
        timeout: 30_000,
        killSignal: "SIGQUIT",
      });
      return engine.signal ?? engine.status;
    },
    /** What the next engine does with what others left, to its end. */
    async recover({ runner } = one) {
      const taken = await runner.recover();
      await runner.idle();
      return taken;
    },
    /** Adds tickets #8 and on, with these bodies, and says yes to each with a press of Run. */
    async others(...bodies: string[]) {
      bodies.forEach((body, i) => {
        more.push({
          ...(issue(8 + more.length, DOCS_TICKET) as RunIssue),
          body: body || `Ticket ${i}.`,
        });
      });
      const input = await routingInput(REGISTRY, file("settings"), one.runner.agents);
      const store = openStore(file("conductor.db"));
      try {
        await syncTickets(store, gh, FAKE_REPO, world.clock.now);
        routeTickets(store, FAKE_REPO, input, world.clock.now);
        for (const { number } of more) {
          const ticket = store.routedTicket(FAKE_REPO, number);
          if (ticket?.state !== "awaiting_approval") continue;
          const { version } = waitingOn(store, ticket, input);
          approve(store, { repo: FAKE_REPO, number }, version, input, world.clock.now, true);
        }
      } finally {
        store.close();
      }
    },
    /** Each run's ticket, and where it is: "cloud", or "mac". */
    where: () =>
      world.read((store) =>
        store
          .openAttempts()
          .map((run) => [run.number, store.cloudRun(run) ? "cloud" : "mac"] as const)
          .toSorted(([a], [b]) => a - b),
      ),
    /** Starts what is due, and doesn't wait for it to end. */
    async begin({ starts } = one) {
      world.pass(60_000);
      await starts.poll();
    },
    /** Where the ticket's first run is in the cloud, as the window is told. */
    place: () => world.read((store) => store.cloudRun({ ...KEY, attempt: 1 })),
    /** Resolves once the agent has committed in its clone there. */
    async worked() {
      const commits = () => {
        try {
          return filesUnder(hub.dir, []).some(
            (path) =>
              /repo\/\.git\/logs\/refs\/heads\/istack/.test(path) &&
              readFileSync(path, "utf8").includes("commit:"),
          );
        } catch {
          return false; // git took one of its own files away meanwhile
        }
      };
      while (!commits()) await sleep(50);
    },
    /** What the engine keeps on disk of its cloud runs. Only listed: files come and go as one is saved. */
    kept: (): string[] =>
      existsSync(file("cloud"))
        ? readdirSync(file("cloud"), { recursive: true, withFileTypes: true })
            .filter((entry) => entry.isFile())
            .map((entry) => join(entry.parentPath, entry.name))
            .toSorted((a, b) => Number(isPartial(a)) - Number(isPartial(b)))
        : [],
    /** All a run was asked, as only the job can read it. */
    asked({ inputs }: HubRun) {
      const parcel = readFileSync(join(hub.dir, "blobs", inputs.parcel ?? ""));
      return unpack(parcel, inputs as unknown as CloudInputs, privateKey);
    },
    /** Has GitHub hand over something else than the first run's job sealed. */
    tamper(change: (result: CloudResult) => object | string) {
      faults.before = async (args) => {
        if (!args.some((arg) => arg.endsWith("/zip"))) return;
        const [{ id, inputs }] = runs() as [HubRun];
        const kept = JSON.parse(readFileSync(this.kept()[0] ?? "", "utf8"));
        const from = { run: id, attempt: 1, request: inputs.request_id ?? "" };
        const sealed = readFileSync(sealedFile(hub, id), "utf8");
        const made = change(JSON.parse(open(sealed, kept.privateKey, from)) as CloudResult);
        const given =
          typeof made === "string"
            ? made
            : seal(JSON.stringify(made), inputs.public_key ?? "", from);
        writeFileSync(sealedFile(hub, id), given);
        faults.before = async () => {};
      };
    },
    /** All that anyone can see of the runs on GitHub: titles, inputs, parcels, logs, sealed results. */
    public: () =>
      runs()
        .flatMap(({ id, display_title, inputs }) => [
          display_title,
          JSON.stringify(inputs),
          Buffer.from(inputs.parcel_key ?? "", "base64").toString("latin1"),
          readFileSync(join(hub.dir, "blobs", inputs.parcel ?? ""), "latin1"),
          readFileSync(logFile(hub, id), "utf8"),
          readFileSync(sealedFile(hub, id), "utf8"),
        ])
        .join("\n"),
    /** Whatever a test left going, runs GitHub doesn't list too, ends before their folders go. */
    async close() {
      if (!existsSync(hub.dir)) return; // closed before
      faults.before = async () => {};
      faults.after = async () => {};
      for (const file of [unlistedFile, deafFile, busyFile]) rmSync(file(hub), { force: true });
      for (const { runner, starts } of engines) {
        for (const live of runner.live.values()) {
          void runner.stopRun(live.attempt).catch(() => {});
        }
        await runner.idle();
        await starts.stop();
      }
      await world.close();
      await endRuns(hub);
      rmSync(w.dir, { recursive: true, force: true });
    },
  };
}

export type CloudWorld = Awaited<ReturnType<typeof cloudWorld>>;
