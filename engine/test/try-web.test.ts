// "Try it" for a web app in another repo (engine/src/try/web-app.ts): the real command, as the window runs it,
// on a pretend GitHub and a local repository, with a pretend `open` that notes what the user's browser would
// be given. No browser, and nothing on the network. On a Mac all of it is behind the real lock.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freePort } from "../../test-support/helpers.ts";
import { prFakeGh } from "../../test-support/pr-fake.ts";
import {
  packageJson,
  VERSION,
  WEB_REPO,
  webPull,
  webTry,
} from "../../test-support/try-web-world.ts";
import { FAKE_LOGIN, REGISTRY } from "../../test-support/worker-fake.ts";
import { type EvidencePage, ROUTES } from "../src/api.ts";
import type { Gh } from "../src/gh.ts";
import { answers, Script } from "../src/prove/web-script.ts";
import { startEngine } from "../src/server.ts";
import { main } from "../src/try/cli.ts";
import { finishedPage } from "../src/try/finished.ts";
import { endLeft, isOurs } from "../src/try/left.ts";
import * as lock from "../src/try/lock.ts";
import { Tries } from "../src/try/runner.ts";
import { toSee, WEB_STEPS } from "../src/try/see.ts";
import { addressOf, isIstack, saysWeb } from "../src/try/web-app.ts";

vi.mock("../src/try/lock.ts", { spy: true });

const MAC = process.platform === "darwin";
const LONG = { timeout: 60_000, interval: 50 };

let dir = "";
const going: Tries[] = [];
const started: ChildProcess[] = [];
const stood: Server[] = [];
beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "istack-try-web-")));
});
afterEach(async () => {
  for (const tries of going.splice(0)) await tries.close();
  for (const child of started.splice(0)) child.kill("SIGKILL");
  for (const server of stood.splice(0)) server.close();
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const RUNS_ON = "setInterval(() => {}, 1000);";

type World = Awaited<ReturnType<typeof webTry>>;

/** Presses "Try it" as the window has the engine do; answers how far it is. */
function press({ env, head }: World): Tries {
  const tries = new Tries({ env });
  going.push(tries);
  tries.start(7, head);
  return tries;
}
async function reaches(tries: Tries, phase: string) {
  const ends = [phase, "closed", "left", "failed"];
  await vi.waitFor(() => expect(ends).toContain(tries.state?.phase), LONG);
  expect(tries.state).toMatchObject({ phase });
}
const addressIn = (words = "") => /http:\/\/\S+/.exec(words)?.[0] ?? "";
const get = async (address: string) => (await fetch(address)).text();
const portOf = (address: string) => Number(new URL(address).port);

describe("trying a web app from the window", { timeout: 120_000 }, () => {
  it("opens the pull request's own version in the browser, the page beside it, and closing it leaves nothing", async () => {
    const world = await webTry(dir);
    const tries = press(world);
    await reaches(tries, "open");
    const [file = "", address = "", ...more] = world.opened();
    expect(more).toEqual([]);
    expect(address).toMatch(/^http:\/\/(?:try-[0-9a-f]{8}\.)?localhost:\d+\/$/);
    expect(tries.state?.says).toContain(address);
    expect(tries.state?.says).toContain("Close it from iStack when you're done");
    expect(await get(address)).toContain(VERSION);
    const page = await readFile(file, "utf8");
    // The order of the page he knows.
    expect(page).toMatch(
      /<img [\s\S]*What changed[\s\S]*Click these[\s\S]*>Proof<[\s\S]*Not proven<[\s\S]*Your call:/,
    );
    expect(page).toContain(`<a href="${address}">`);
    for (const { do: step } of WEB_STEPS) expect(page).toContain(step);
    expect(page).not.toContain("are pretend"); // as iStack's own samples are
    expect(await world.copies()).toHaveLength(1);
    tries.stop();
    await reaches(tries, "closed");
    expect(await answers(portOf(address))).toBe(false);
    expect(await world.copies()).toEqual([]);
  });

  it("waits until the app serves, when that only tried its port out before, as Vite does", async () => {
    // Its own port, open until someone calls, shut again for a while, and only then open for good.
    const triesFirst = `import { createServer as opens } from "node:net";
      import { createServer } from "node:http";
      const at = [Number(process.env.PORT), "127.0.0.1"];
      const serve = () => createServer((_, answer) => answer.end("It serves.")).listen(...at);
      const tried = opens().listen(...at);
      tried.once("connection", () => tried.close(() => setTimeout(serve, 1000)));`;
    const world = await webTry(dir, {}, { "server.mjs": triesFirst });
    const tries = press(world);
    await vi.waitFor(() => expect(["open", "failed"]).toContain(tries.state?.phase), LONG);
    expect(tries.state, tries.state?.says).toMatchObject({ phase: "open" });
    expect(await get(world.opened()[1] ?? "")).toBe("It serves.");
  });

  it("shows the data its own script made up, says so, and gives it no login and no home of the user's", async () => {
    const world = await webTry(dir);
    const tries = press(world);
    await reaches(tries, "open");
    const [file = "", address = ""] = world.opened();
    expect(await get(address)).toContain("a made-up entry");
    expect(tries.state?.says).toContain("use the made-up account, never your own");
    const page = await readFile(file, "utf8");
    expect(page).toContain("Sign in as &#60;sam@example.com&#62;, password: sample");
    const about = JSON.parse(await get(`${address}about`));
    expect(JSON.stringify(about.env)).not.toContain("secret-");
    const [copy = ""] = await world.copies();
    expect(about.cwd).toBe(join(world.env.TMPDIR, copy, "clone"));
    expect(about.env.HOME).toContain(join(world.env.TMPDIR, copy));
    expect(about.env.BROWSER).toBe("none");
    expect(Object.keys(about.env)).not.toEqual(expect.arrayContaining(["ISTACK_DB"]));
  });

  it("says that one with no sample data can't be tried if it wants a real account", async () => {
    const tries = press(await webTry(dir, { istack: undefined }));
    await reaches(tries, "open");
    expect(tries.state?.says).toContain("it can't be tried without a real account");
    expect(tries.state?.says).toContain('"istack": { "seed": "<its script>" }');
    expect(await get(addressIn(tries.state?.says))).toContain("no data");
  });

  it("keeps two at once apart: a port and a copy each, and closing one leaves the other", async () => {
    const world = await webTry(dir);
    const [one, two] = [press(world), press(world)];
    await Promise.all([reaches(one, "open"), reaches(two, "open")]);
    const [first, second] = [one, two].map(({ state }) => addressIn(state?.says)) as [
      string,
      string,
    ];
    expect(portOf(first)).not.toBe(portOf(second));
    expect(await world.copies()).toHaveLength(2);
    one.stop();
    await reaches(one, "closed");
    expect(await answers(portOf(first))).toBe(false);
    expect(await get(second)).toContain(VERSION);
    expect(await world.copies()).toHaveLength(1);
  });

  it("ends what the app started and hid from it, and only then says that it is closed", async () => {
    const pid = "notes.pid";
    const hides = `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const left = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
left.unref();
writeFileSync("${pid}", String(left.pid));
await import("./server.mjs");
`;
    const scripts = { dev: "node hides.mjs" };
    const world = await webTry(dir, { scripts, istack: undefined }, { "hides.mjs": hides });
    const tries = press(world);
    await reaches(tries, "open");
    const [copy = ""] = await world.copies();
    const left = Number(readFileSync(join(world.env.TMPDIR, copy, "clone", pid), "utf8"));
    // Not by a signal: a container may leave the ended ones in its list, as zombies.
    const runs = () =>
      /^[^Z\s]/.test(
        spawnSync("ps", ["-o", "stat=", "-p", `${left}`])
          .stdout.toString()
          .trim(),
      );
    expect(runs()).toBe(true);
    tries.stop();
    await reaches(tries, "closed");
    expect(runs()).toBe(false);
  });

  // Downloads its packages, so only where that is asked for: on GitHub's Macs, behind the lock.
  it.runIf(process.env.ISTACK_REAL_PACKAGES === "1")(
    "opens a real Vite app",
    {
      timeout: 400_000,
    },
    async () => {
      const app = join(import.meta.dirname, "../../test-support/vite-app");
      const names = await readdir(app);
      const files = names.map(async (name) => [name, await readFile(join(app, name), "utf8")]);
      const world = await webTry(dir, {}, Object.fromEntries(await Promise.all(files)));
      const tries = press(world);
      await vi.waitFor(() => expect(tries.state?.phase).not.toBe("preparing"), {
        ...{ timeout: 300_000, interval: 500 },
      });
      expect(tries.state, tries.state?.says).toMatchObject({ phase: "open" });
      const address = world.opened()[1] ?? "";
      expect(await get(address)).toContain("/@vite/client"); // served by Vite, at the name it was opened at
      expect(await get(`${address}main.js`)).toContain("Built by Vite");
      tries.stop();
      await reaches(tries, "closed");
      expect(await world.copies()).toEqual([]);
    },
  );

  it("closes with the engine, even one that was killed", async () => {
    const world = await webTry(dir);
    const runner = pathToFileURL(join(import.meta.dirname, "../src/try/runner.ts")).href;
    const engine = spawn(
      process.execPath,
      [
        ...["--input-type=module", "-e"],
        `import { Tries } from ${JSON.stringify(runner)};
         new Tries({ env: process.env }).start(7, ${JSON.stringify(world.head)});`,
      ],
      { env: world.env, stdio: "ignore" },
    );
    started.push(engine);
    await vi.waitFor(() => expect(world.opened()).toHaveLength(2), LONG);
    const address = world.opened()[1] ?? "";
    expect(await get(address)).toContain(VERSION);
    engine.kill("SIGKILL");
    await vi.waitFor(async () => expect(await world.copies()).toEqual([]), LONG);
    expect(await answers(portOf(address))).toBe(false);
  });
});

const ISTACK = '{"name":"istack"}';
/** The install script of a package "electron" that a version brings itself; it notes that it ran. */
const INSTALLS = {
  "node_modules/electron/install.js": `require("node:fs").writeFileSync("installed", "");`,
};

/** An npm in `bin` that does nothing, where iStack's own build would run the real one; answers the PATH. */
async function idleNpm(bin: string) {
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "npm"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return `${bin}:${process.env.PATH}`;
}

describe("what its repo is, and so the lock it gets", { timeout: 60_000 }, () => {
  it("isn't for the version to say: a web app's that calls itself istack opens as the web app it is", async () => {
    const world = await webTry(dir, { name: "istack" }, INSTALLS);
    await idleNpm(world.bin);
    const tries = press(world);
    await reaches(tries, "open");
    expect(await get(addressIn(tries.state?.says))).toContain(VERSION);
    const [copy = ""] = await world.copies();
    expect(existsSync(join(world.env.TMPDIR, copy, "clone/installed"))).toBe(false);
  });

  it("is the same for iStack: a version of it that goes by another name opens on iStack's samples", async () => {
    // Of all practice.ts takes from the version, only the first: it says that the window is on its way.
    const opens = `${RUNS_ON}\nprocess.send("open");\nawait new Promise(() => {});`;
    const window = { "test-support/alfred-bridge-fake.ts": opens };
    const files = { ...INSTALLS, ...window };
    const world = await webTry(dir, { name: "other" }, files, ISTACK);
    await idleNpm(world.bin);
    const tries = press(world);
    await reaches(tries, "open");
    expect(tries.state?.says).toContain("Close its window when you're done");
    expect(world.opened()).toEqual([expect.stringMatching(/pr-7\.html$/)]);
  });

  it("is a web app when its default branch has no package.json yet", async () => {
    const world = await webTry(dir, { name: "istack" }, {}, null);
    await reaches(press(world), "open");
    expect(await get(world.opened()[1] ?? "")).toContain(VERSION);
  });

  it("isn't guessed: when GitHub can't say, nothing is opened, and it says so", async () => {
    const world = await webTry(dir);
    const gh = join(world.bin, "gh");
    await rename(gh, `${gh}-answers`);
    const fails = `case "$*" in *contents/package.json) echo "gh: Bad Gateway (HTTP 502)" >&2; exit 1;; esac`;
    await writeFile(gh, `#!/bin/sh\n${fails}\nexec "$0-answers" "$@"\n`, { mode: 0o755 });
    const tries = press(world);
    await reaches(tries, "failed");
    expect(tries.state?.says).toContain(`couldn't say whether ${WEB_REPO} is iStack itself`);
    expect(tries.state?.says).toContain("HTTP 502");
    expect(world.opened()).toEqual([]);
  });

  it("is what the window said before the press: the engine hands it on", async () => {
    const pull = await webPull(dir, { name: "istack" });
    const command = join(dir, "try.cjs");
    const log = join(dir, "log");
    await writeFile(
      command,
      `require("node:fs").writeFileSync(${JSON.stringify(log)}, process.argv.slice(2).join(" "));`,
    );
    const tries = new Tries({ env: process.env, command });
    going.push(tries);
    const server = await startEngine({
      ...{ port: 0, settingsFile: join(dir, "settings"), ledgerFile: join(dir, "ledger.jsonl") },
      ...{ registryFile: REGISTRY, ticketsFile: join(dir, "conductor.db"), build: "test" },
      ...{ gh: prFakeGh(() => pull.world), repo: WEB_REPO, tries },
    });
    const post = async (path: string, body: object) => {
      const { port } = server.address() as AddressInfo;
      const headers = { "content-type": "application/json" };
      const sent = { method: "POST", headers, body: JSON.stringify(body) };
      return (await fetch(`http://127.0.0.1:${port}${path}`, sent)).json();
    };
    const { see } = (await post(ROUTES.evidence, { pr: 7 })) as EvidencePage;
    expect(see).toMatchObject({ kind: "app", web: true });
    expect(see?.risk).toBe(lock.lockWords(process.platform, true));
    await post(ROUTES.tryStart, { pr: 7, head: pull.head });
    await reaches(tries, "closed");
    server.close();
    expect(await readFile(log, "utf8")).toBe(`--pr 7 --head ${pull.head} --repo-is web`);
    // And that is the one answer the command goes by.
    pull.world.mainPackageJson = ISTACK;
    const { said, shown } = await run(pull, { args: ["--repo-is", "web"], opened: ctrlC });
    expect(said.join("\n")).toContain(lock.lockWords(process.platform, true));
    expect(portOf(shown[1] ?? "")).toBeGreaterThan(0);
  });
});

/** A server of the user's own on this port. */
async function stands(port = 0) {
  const other = createServer((_, answer) => answer.end("the user's own")).listen(port, "localhost");
  await new Promise((done) => other.once("listening", done));
  stood.push(other);
  return (other.address() as AddressInfo).port;
}

/** Notes that it is here, then waits until the test lets it go on. */
const WAITS = `import { existsSync, writeFileSync } from "node:fs";
writeFileSync("here", "");
while (!existsSync("go")) await new Promise((done) => setTimeout(done, 20));
`;

describe("the user's own app on the port it must have", { timeout: 60_000 }, () => {
  /** Tries an app one of whose scripts waits, while the user's own takes its port. */
  async function meets(files: Record<string, string>) {
    const port = await freePort();
    const world = await webTry(dir, { istack: { port, seed: "seed" } }, files);
    const tries = press(world);
    const [here, go] = await vi.waitFor(async () => {
      const [copy = ""] = await world.copies();
      const clone = join(world.env.TMPDIR, copy, "clone");
      expect(existsSync(join(clone, "here"))).toBe(true);
      return [join(clone, "here"), join(clone, "go")] as const;
    }, LONG);
    await stands(port);
    await writeFile(go, "");
    await vi.waitFor(() => expect(["open", "failed"]).toContain(tries.state?.phase), LONG);
    expect(world.opened()).toEqual([]);
    expect(tries.state?.says).toContain(`another program is on port ${port}`);
    expect(existsSync(here)).toBe(false);
  }

  it("is never opened when it came up while the sample data was made", () =>
    meets({ "seed.mjs": WAITS, "server.mjs": RUNS_ON }));

  // Only there is it asked who listens.
  it.runIf(MAC)("is never opened when it came up just before the app did", () =>
    meets({ "server.mjs": `${WAITS}${RUNS_ON}` }),
  );

  /** A server on this port, as a program; `away`: in a process group of its own. */
  const serves = (port: number, away = false) => {
    const server = `require("node:http").createServer((_, a) => a.end("ours")).listen(${port}, "127.0.0.1")`;
    return away
      ? `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(server)}], { detached: true, stdio: "ignore" }); ${RUNS_ON}`
      : server;
  };

  // Not every machine of GitHub's has lsof; its Macs do.
  it.runIf(existsSync("/usr/sbin/lsof") || existsSync("/usr/bin/lsof"))(
    "is told from the app by who listens there",
    async () => {
      const own = join(dir, "copy/clone");
      const mark = join(dir, "copy/mark");
      await mkdir(own, { recursive: true });
      await writeFile(mark, "");
      const starts = async (away: boolean) => {
        const port = await freePort();
        const env = { PATH: process.env.PATH, HOME: own };
        const places = { env: process.env, own: [own], mark, local: true, only: port };
        const command = lock.locked([process.execPath, "-e", serves(port, away)], places);
        const script = new Script(command, { cwd: own, env });
        await script.up(port);
        return { port, script };
      };
      const near = await starts(false);
      expect(await isOurs(near.port, near.script.group, mark)).toBe(true);
      expect(await isOurs(near.port, near.script.group)).toBe(true); // its group says enough
      const away = await starts(true);
      expect(await isOurs(away.port, away.script.group, mark)).toBe(true);
      expect(await isOurs(away.port, away.script.group, join(dir, "other/mark"))).toBe(false);
      expect(await isOurs(await stands(), near.script.group, mark)).toBe(false);
      expect(await isOurs(await freePort(), near.script.group, mark)).toBe(false); // nobody
      await Promise.all([near.script.end(), away.script.end()]);
      expect(await endLeft(mark)).toBeNull();
    },
  );
});

/** The command in this process, on what `webPull` made; `show` notes what would be opened. */
async function run(
  { url, world }: Awaited<ReturnType<typeof webPull>>,
  { args = [] as string[], openMs = 20_000, opened = async (_: string) => {}, env = {} } = {},
) {
  const answer = prFakeGh(() => world);
  const gh: Gh = async (asked) => (asked[1] === "user" ? `${FAKE_LOGIN}\n` : answer(asked));
  const said: string[] = [];
  const shown: string[] = [];
  const end = await main(["--pr", "7", ...args], {
    ...{ gh, url, openMs, repo: async () => WEB_REPO, say: (line) => said.push(line) },
    env: { PATH: process.env.PATH, ISTACK_ENGINE_PORT: "1", ...env },
    show: async (what) => {
      shown.push(what.endsWith(".html") ? await readFile(what, "utf8") : what);
      if (!what.endsWith(".html")) await opened(what);
    },
  }).catch((error: Error) => error);
  const page = said.find((line) => line.startsWith("Page: "))?.slice("Page: ".length);
  if (page) await rm(dirname(page), { recursive: true, force: true });
  return { end: String(end), said, shown };
}
const ctrlC = async () => void process.emit("SIGINT", "SIGINT");
/** An app that says this and ends so, or goes on without a port. */
const says = (words: string, then: string) => ({
  "server.mjs": `console.log(${JSON.stringify(words)});\n${then}\n`,
});
interface Down {
  when: string;
  /** Its package.json and its files, where they aren't as usual. */
  more?: object;
  files?: Record<string, string>;
  /** All of this is said. */
  words: string[];
}
const DOWN: Down[] = [
  {
    when: "it ends",
    files: says("no database at localhost", "process.exit(1);"),
    words: ["it ended with 1", "no database at localhost", '"istack": { "script"', "real account"],
  },
  {
    when: "it is on another port",
    files: says("ready", RUNS_ON),
    words: ["nothing answered on port", "printed:\nready", '"istack": { "script"'],
  },
  {
    when: "it is Vite, which takes no port",
    files: says("  VITE v8.4.6  ready in 120 ms", RUNS_ON),
    words: ["VITE v8.4.6", "server: { port: Number(process.env.PORT) || 5173, strictPort: true }"],
  },
  {
    when: "nothing says how it starts",
    more: { scripts: { build: "x" }, istack: undefined },
    words: ["has no script dev or start", '"istack": { "script"'],
  },
  {
    when: "the script it names isn't there",
    more: { istack: { script: "preview" } },
    words: ['no script "preview"'],
  },
  {
    when: "its data can't be made",
    files: { "seed.mjs": 'console.log("no table"); process.exit(1);' },
    words: ['its script "seed", which makes its sample data: it ended with 1', "no table"],
  },
  {
    when: "its packages weren't installed",
    more: { dependencies: { vite: "8.4.6" } },
    words: ["packages couldn't be installed", "no pnpm-lock.yaml"],
  },
];

describe("a web app that can't come up", { timeout: 60_000 }, () => {
  it.each(DOWN)("says why, what it printed last and what to add, when $when", async (down) => {
    const { end, shown } = await run(await webPull(dir, down.more, down.files), { openMs: 1500 });
    for (const one of down.words) expect(end).toContain(one);
    expect(shown).toEqual([]);
  });

  it("is told in the window too, whole and line by line", async () => {
    const lines = Array.from({ length: 15 }, (_, i) => `line ${i} of what it printed`).join("\n");
    const tries = press(await webTry(dir, {}, says(lines, "process.exit(1);")));
    await reaches(tries, "failed");
    expect(tries.state?.says).toContain(`\n${lines}`);
  });

  it("starts nothing when another program has the port it must have", async () => {
    const port = await stands();
    const made = join(dir, "made");
    const seed = `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(made)}, "");`;
    const pull = await webPull(dir, { istack: { port, seed: "seed" } }, { "seed.mjs": seed });
    const { end, shown } = await run(pull);
    expect(end).toContain(`another program is on port ${port}, which this app needs`);
    expect(shown).toEqual([]);
    expect(existsSync(made)).toBe(false);
    const own = await run(pull, { env: { ISTACK_ENGINE_PORT: String(port) } });
    expect(own.end).toContain(`port ${port} is iStack's own`);
  });

  it("says that it stopped by itself, when it does while it is open", async () => {
    const crashes = `import { createServer } from "node:http";
      createServer((_, answer) => { answer.end("bye"); console.log("out of memory"); setTimeout(() => process.exit(1), 50); })
        .listen(Number(process.env.PORT), "localhost");`;
    const pull = await webPull(dir, {}, { "server.mjs": crashes });
    const { end } = await run(pull, { opened: async (address) => void (await get(address)) });
    expect(end).toMatch(/The app stopped by itself: it ended with 1\.\n[\s\S]*out of memory/);
  });
});

describe("what it is kept from", { timeout: 60_000 }, () => {
  it.each(["web", "istack"])(
    "runs both scripts of a version named %s behind the lock, with no port but its own",
    async (name) => {
      const pull = await webPull(dir, { name }, INSTALLS);
      const env = { PATH: await idleNpm(join(dir, "bin")) };
      const { shown, said } = await run(pull, { env, opened: ctrlC });
      const port = portOf(shown[1] ?? "");
      const calls = vi.mocked(lock.locked).mock.calls.filter(([command]) => command[1] === "--run");
      expect(calls.map(([command]) => command[2])).toEqual(["seed", "dev"]);
      for (const [, places] of calls) expect(places).toMatchObject({ only: port, local: true });
      expect(said.join("\n")).toContain("opens it in your own browser");
    },
  );

  it("opens no folder of the user's to a version that put a link to it where programs are looked for", async () => {
    const [bin, theirs] = [join(dir, "copy/a.tmp/bin"), join(dir, "home/Documents")];
    for (const folder of [bin, join(theirs, "journal")]) await mkdir(folder, { recursive: true });
    const env = { HOME: join(dir, "home"), PATH: `${bin}:${process.env.PATH}` };
    const profile = () => lock.lockProfile({ env, own: [dirname(bin)], local: true, only: 5000 });
    const before = profile();
    for (const name of ["npm", "node"]) await symlink(join(theirs, "journal"), join(bin, name));
    expect(profile()).toBe(before);
    await rm(bin, { recursive: true });
    await symlink(join(theirs, "journal"), bin);
    await mkdir(join(theirs, "journal/npm"));
    expect(profile()).toBe(before);
  });

  it("says in one line what it can't reach, and that its page is a page like any", () => {
    const words = lock.lockWords("darwin", true);
    expect(words).toMatch(/can't reach your iStack, your logins, your home folder.*network/);
    expect(words).toContain("its page can use the network as any page can");
    expect(lock.lockWords("linux", true)).toContain("can't lock it away");
    expect(lock.lockWords("linux", true)).not.toContain("sample data");
  });

  // Elsewhere there is no lock.
  it.runIf(MAC)("reaches no other program's server, no home folder and no network", async () => {
    const port = await stands();
    const tries = `import { readdirSync } from "node:fs";
const got = {};
const ask = async (name, work) => { try { got[name] = String(await work()).slice(0, 20); } catch { got[name] = "no"; } };
await ask("server", async () => (await fetch("http://localhost:${port}/")).text());
await ask("network", async () => (await fetch("https://registry.npmjs.org/")).status);
await ask("home", () => readdirSync(${JSON.stringify(homedir())}));
console.log(JSON.stringify(got));`;
    const { end } = await run(await webPull(dir, { name: "istack" }, { "server.mjs": tries }));
    expect(end).toContain('{"server":"no","network":"no","home":"no"}');
  });

  it("opens at a name of its own where there are such names, so it gets no other app's cookies", async () => {
    const found = (address: string) => (async () => [{ address, family: 4 }]) as never;
    const names = await Promise.all([1, 2].map(() => addressOf(5000, found("127.0.0.1"))));
    for (const name of names) expect(name).toMatch(/^http:\/\/try-[0-9a-f]{8}\.localhost:5000\/$/);
    expect(names[0]).not.toBe(names[1]);
    const none = (async () => Promise.reject(new Error("ENOTFOUND"))) as never;
    // One that is found somewhere else is somebody else's.
    for (const find of [none, found("203.0.113.9")])
      expect(await addressOf(5000, find)).toBe("http://localhost:5000/");
  });
});

describe("which repos and changes it is for", () => {
  const github = (world: object): Gh => prFakeGh(() => ({ repo: WEB_REPO, ...world }) as never);

  it("knows iStack itself by its default branch alone, and a version with an app by its own word", async () => {
    const istack = await readFile(join(import.meta.dirname, "../../package.json"), "utf8");
    const own = (world: object) => isIstack(github(world), WEB_REPO);
    expect(await own({ mainPackageJson: istack })).toBe(true);
    expect(await own({ mainPackageJson: packageJson(), packageJson: istack })).toBe(false);
    expect(await own({ mainPackageJson: "half of {", packageJson: istack })).toBe(false);
    expect(await own({ packageJson: istack })).toBe(false);
    const web = (text?: string) => saysWeb(github({ packageJson: text }), WEB_REPO, 7);
    expect(await web(packageJson())).toBe(true);
    expect(await web(packageJson({ istack: undefined }))).toBe(true);
    expect(await web(packageJson({ scripts: {}, istack: { script: "gone" } }))).toBe(true);
    expect(await web(packageJson({ scripts: { test: "x" }, istack: undefined }))).toBe(false);
    expect(await web()).toBe(false);
  });

  it("gives a button and steps for a change to the app, and none for its tests and docs", () => {
    const see = (files: string[], body = "") => toSee(body, files, "It runs code.", true);
    expect(see(["src/pages/today.tsx"])).toMatchObject({
      ...{ kind: "app", web: true, own: false, steps: WEB_STEPS, risk: "It runs code." },
      missing: expect.stringContaining("doesn't say what to click"),
    });
    const own = "## Evidence\n1. Click **Save**. You should see: the entry.";
    expect(see(["package.json"], own)).toMatchObject({
      ...{ own: true, missing: null, steps: [{ do: "Click Save", see: "The entry." }] },
    });
    const aside = ["README.md", "docs/a.html", "src/a.test.tsx", "e2e/b.ts", ".github/ci.yml"];
    expect(see(aside).kind).toBe("check");
    expect(toSee("", ["src/pages/today.tsx"], "").kind).toBe("check"); // iStack's own app is in app/
    expect(toSee("", ["app/page.tsx"], null, true).kind).toBe("check"); // with no app to open
  });

  it("says on the finished ticket's page what pressing the button means for a web app", async () => {
    const { world } = await webPull(dir);
    const page = await finishedPage({
      ...{ ticketsFile: join(dir, "conductor.db"), repo: WEB_REPO, pr: 7, shipped: false },
      gh: prFakeGh(() => world),
      read: async () => ({ pr: { head: "a" }, criteria: [] }) as unknown as EvidencePage,
    });
    expect(page.see).toMatchObject({ kind: "app", web: true });
    expect(page.see?.risk).toBe(lock.lockWords(process.platform, true));
  });

  it("makes the page alone without running anything", async () => {
    const { end, shown } = await run(await webPull(dir), { args: ["--page-only"] });
    expect(end).toContain("None of the pull request's code ran");
    expect(shown).toHaveLength(1);
    expect(shown[0]).toContain("opens it in your browser");
  });
});
