// Trying a pull request (engine/src/try) on a fake GitHub, a local repository standing in for it, and
// a fake npm that records what the copy's install and build are given. Nothing here opens the app,
// a browser, or anything on the network.
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PrWorld } from "../../test-support/pr-fake.ts";
import { greenWorld, HEAD, prFakeGh } from "../../test-support/pr-fake.ts";
import { originWithPr } from "../../test-support/review-fixtures.ts";
import type { Gh } from "../src/gh.ts";
import { readFacts } from "../src/review/facts.ts";
import { main, type TryDeps } from "../src/try/cli.ts";
import * as still from "../src/try/left.ts";
import { NO_NOTES, parseNotes } from "../src/try/notes.ts";
import { readPictures } from "../src/try/pictures.ts";

vi.mock("../src/try/left.ts", { spy: true });

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("the picture")]);
const SECRETS = {
  GH_TOKEN: "secret-gh",
  GITHUB_TOKEN: "secret-github",
  ANTHROPIC_API_KEY: "secret-key",
  CLAUDE_CODE_OAUTH_TOKEN: "secret-claude",
  AWS_SECRET_ACCESS_KEY: "secret-aws",
  SSH_AUTH_SOCK: "/secret-ssh",
  NPM_TOKEN: "secret-npm",
};

interface World extends PrWorld {
  pr: PrWorld["pr"] & { state: string; isCrossRepository: boolean; author: { login: string } };
}

let dir = "";
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "istack-try-test-"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

function openWorld(change: (world: World) => void = () => {}): World {
  const green = greenWorld();
  const pr = { ...green.pr, state: "OPEN", isCrossRepository: false, author: { login: "me" } };
  const world = { ...green, pr };
  change(world);
  return world;
}

/** The fake GitHub, signed in as `me`, whose artifact holds real PNG bytes. */
function github(world: World): Gh {
  const answer = prFakeGh(() => world);
  return async (args) => {
    if (args[1] === "user") return "me\n";
    if (args.includes(".default_branch")) return "main\n";
    const said = await answer(args);
    if (args[1] !== "download") return said;
    const to = args[args.indexOf("-D") + 1] ?? "";
    for (const file of world.artifact?.files ?? []) await writeFile(join(to, file), PNG);
    return said;
  };
}

/** Runs the command on `world`; answers what it said, the pages it showed and their text. */
async function run(world: World, args: string[] = ["--page-only"], more: Partial<TryDeps> = {}) {
  const said: string[] = [];
  const shown: string[] = [];
  const deps: TryDeps = {
    ...{ gh: github(world), repo: async () => world.repo, env: { PATH: process.env.PATH } },
    say: (line) => said.push(line),
    show: async (file) => void shown.push(await readFile(file, "utf8")),
    ...more,
  };
  const pr = String(world.pr.number);
  const end = await main(["--pr", pr, ...args], deps).catch((error: Error) => error);
  const page = said.find((line) => line.startsWith("Page: "))?.slice("Page: ".length);
  if (page) await rm(dirname(page), { recursive: true, force: true });
  return { end, said, shown, page: shown[0] ?? "" };
}

describe("which pull requests are opened", () => {
  it.each([
    ["a fork's", { isCrossRepository: true }, "comes from a fork"],
    ["another account's", { author: { login: "someone" } }, "opened by another account"],
  ])("refuses %s, before it reads or fetches anything else", async (_, pr, why) => {
    const world = openWorld((one) => Object.assign(one.pr, pr));
    const calls: string[][] = [];
    const gh: Gh = (args) => {
      calls.push(args);
      return github(world)(args);
    };
    const { end, said } = await run(world, [], { gh, url: join(dir, "never-fetched") });
    expect(String(end)).toContain(why);
    expect(calls.map((args) => args.slice(0, 2).join(" "))).toEqual(["pr view", "api user"]);
    expect(said).toEqual([]);
  });
});

describe("the page", () => {
  it("puts pictures first, then the change, the steps, the proof, what isn't proven and the call", async () => {
    const { page, said } = await run(openWorld());
    const parts = ["<img ", "What changed", "Click these", ">Proof<", "Not proven<", "Your call:"];
    const places = parts.map((part) => page.indexOf(part));
    expect(places).not.toContain(-1);
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(page).toContain(`data:image/png;base64,${PNG.toString("base64")}`);
    expect(page.match(/Has proof\./g)).toHaveLength(2);
    expect(page).toContain("Nobody wrote steps for this change");
    expect(page).toContain("Merge this, or send it back?");
    expect(said[0]).toContain(HEAD);
  });

  it("uses the notes' words, steps and pictures, and refuses a fourth step", async () => {
    const step = { do: "Press Approve", see: "It moves to Working" };
    const notes = {
      changed: ["The list remembers where you were."],
      clicks: [step],
      pictures: [{ file: "answer.png", shows: "The list, reopened" }],
      unproven: ["Nobody tried it on a slow Mac."],
      pick: "Merge it.",
    };
    const file = join(dir, "notes.json");
    await writeFile(file, JSON.stringify(notes));
    const { page } = await run(openWorld(), ["--page-only", "--notes", file]);
    for (const words of [...notes.changed, step.do, step.see, "The list, reopened"]) {
      expect(page).toContain(words);
    }
    expect(page).toContain("Nobody tried it on a slow Mac.");
    expect(page).not.toContain("Nobody wrote steps");
    const four = JSON.stringify({ clicks: [step, step, step, step] });
    expect(() => parseNotes(four)).toThrow("3 is the most");
  });

  it("shows each view once, in the look the sample app opens in", async () => {
    const world = openWorld((one) => {
      one.pr.body = "Closes #7.";
      const files = ["a/arcade-list.png", "b/midnight-list.png", "arcade-x/asked.png"];
      one.artifact = { id: 77, files: [...files, "midnight-x/asked.png", "a/notes.txt"] };
    });
    const pictures = [{ file: "asked.png", shows: "He asks" }];
    const facts = await readFacts(github(world), world.repo, world.pr.number);
    const names = async (notes: typeof NO_NOTES) =>
      (await readPictures(github(world), facts, notes)).pictures.map((one) => one.file);
    expect(await names(NO_NOTES)).toEqual(["b/midnight-list.png", "midnight-x/asked.png"]);
    expect(await names({ ...NO_NOTES, pictures })).toEqual(["midnight-x/asked.png"]);
  });

  it("says a criterion without proof has none, and advises against merging on a red check", async () => {
    const world = openWorld((one) => {
      one.pr.body = "Closes #7.\n\n## Done criteria and proof\n- C1 It answers: trust me.\n";
      for (const ran of one.runs) ran.conclusion = "failure";
    });
    const { page } = await run(world);
    expect(page.match(/No proof yet\./g)).toHaveLength(2);
    expect(page).not.toContain("Has proof.");
    expect(page).toContain("GitHub's checks failed");
    expect(page).toContain("Don&#39;t merge yet");
  });

  it("asks for the user's approval of changed tests before it suggests merging", async () => {
    const world = openWorld((one) => {
      const guard = one.statuses[0];
      if (!guard) throw new Error("no guard status to change");
      guard.state = "failure";
      guard.description =
        "1 existing test was deleted. If you agree, add the tests-approved label to pass this check.";
    });
    const { page } = await run(world);
    const call = page.slice(page.indexOf("Your call:"));
    expect(call).toContain("Approve its changes to existing tests and merge it, or send it back?");
    expect(call).toContain("Look at the test changes first.");
    expect(page).toContain("check for changed tests hasn't got your approval");
    // An agent's own pick can't hide it.
    const file = join(dir, "notes.json");
    await writeFile(file, JSON.stringify({ pick: "Merge it." }));
    const noted = (await run(world, ["--page-only", "--notes", file])).page;
    expect(noted.match(/approve its changes to existing tests/gi)).toHaveLength(2);
  });

  it("gives the pull request's account of the change as its own words, unchecked", async () => {
    const claim = "Search no longer loses results and is ten times faster.";
    const world = openWorld((one) => {
      one.pr.body = `Closes #7.\n\n## What and why\n${claim}\n`;
    });
    const { page } = await run(world);
    const under = (heading: string) => page.slice(page.indexOf(`<h2>${heading}</h2>`));
    expect(under("What changed")).toMatch(
      /^<h2>What changed<\/h2>\s*<p>The pull request says this\. This page didn't check it:<\/p>/,
    );
    expect(under("What changed")).toContain(claim);
    expect(under("Not proven")).toContain("“What changed” is the pull request&#39;s own word");
  });

  it.each([
    ["CI kept no pictures", { artifact: null }, "uploaded no e2e-results"],
    ["CI hasn't run", { runs: [] }, "haven't run on this version"],
  ])("is complete, and says so, when %s", async (_, change, why) => {
    const { page } = await run(openWorld((one) => Object.assign(one, change)));
    expect(page).not.toContain("<img ");
    expect(page).toContain("No pictures.");
    expect(page).toContain(why);
    for (const part of ["What changed", "Click these", "Your call:", "</html>"]) {
      expect(page).toContain(part);
    }
  });

  it("shows hostile text as text, runs no script and loads nothing", async () => {
    const evil = `"><img src=x onerror=alert(1)><script>alert(1)</script>'\u202e`;
    const world = openWorld((one) => {
      one.pr.title = evil;
      one.pr.body = `Closes #7.\n\n## What and why\n${evil} [go](javascript:alert(1)) ![x](https://evil.test/x.png)\n\n## Done criteria and proof\n- C1 ${evil}\n\n## Risk and rollback\n${evil}\n`;
      const ticket = one.issues[0];
      if (ticket) ticket.body = `### Done criteria\n- [ ] ${evil}. Check: ${evil}\n`;
      if (one.artifact) one.artifact.files = [`shot/<img src=x onerror=alert(1)>.png`];
    });
    const { page } = await run(world);
    const tags = new Set([...page.matchAll(/<([a-z][\w-]*)/gi)].map((match) => match[1]));
    expect(tags).not.toContain("script");
    // The one picture, whose source is in the page; the pull request's own tags are only text.
    const images = [...page.matchAll(/<img [^>]*>/g)].map((match) => match[0]);
    expect(images).toHaveLength(1);
    expect(images[0]).toMatch(/^<img src="data:image\/png;base64,[\w+/=]+" alt="[^"<>]*">$/);
    expect(page).toContain("&#60;script&#62;");
    expect(page).not.toContain("\u202e");
    expect(page).not.toMatch(/evil\.test|<link|@import|url\(/i);
    const links = [...page.matchAll(/(?:href|src)="([^"]*)"/g)].map((match) => match[1] ?? "");
    for (const link of links) {
      expect(link).toMatch(/^(?:https:\/\/github\.com\/owner\/repo\/|data:image\/png;base64,)/);
    }
    expect(page).toContain("default-src 'none'; img-src data:;");
  });
});

/**
 * A fake npm (pnpm is run through it) and practice; each adds what it was given to `log`. `build`
 * is what the build does.
 */
async function fakeTools(log: string, app: string, build: string) {
  const bin = join(dir, "bin");
  await mkdir(bin);
  const record = (name: string) =>
    `require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ step: ${JSON.stringify(name)}, args: process.argv.slice(2), cwd: process.cwd(), env: process.env, version: require("node:fs").readFileSync("version.txt", "utf8") }) + "\\n");`;
  const electron = JSON.stringify(record("electron"));
  // iStack runs npm in an empty folder of its own, and names the copy after the script that goes there.
  const npm = `#!${process.execPath}
const at = process.argv.indexOf("-c");
if (at > 0) process.chdir(process.argv[at + 2]);
${record("npm")}
const { mkdirSync, writeFileSync } = require("node:fs");
mkdirSync("node_modules/electron", { recursive: true });
writeFileSync("node_modules/electron/install.js", ${electron});
if (process.argv.at(-1) === "build") { ${build} }
`;
  await writeFile(join(bin, "npm"), npm, { mode: 0o755 });
  const practice = join(dir, "opens.cjs");
  await writeFile(practice, `${record("practice")}\n${app}\n`);
  return { practice, path: `${bin}:${process.env.PATH}` };
}

interface Step {
  step: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  version: string;
}

/** How a test opens it: what the build does, the command's flags, and the pnpm its package.json pins. */
type OpenWith = Partial<TryDeps> & { build?: string; args?: string[]; pin?: string };

describe("opening the app", { timeout: 60_000 }, () => {
  /** The one folder outside the copy that its programs may write in, on a Mac too, for these tests. */
  const notes = () => join(dir, "notes");
  beforeEach(() => mkdir(notes()));

  /** A repository with PR #7, and the command run on it with secrets around it. */
  async function open(
    head?: string,
    app = 'process.send("open");',
    { build = "", args = [], pin = "pnpm@12.29.0", ...more }: OpenWith = {},
  ) {
    const files = {
      "version.txt": "the pull request's",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "package.json": JSON.stringify({ type: "commonjs", packageManager: pin }),
    };
    const origin = await originWithPr(dir, files);
    const world = openWorld((one) => {
      Object.assign(one.pr, { number: 7, headRefOid: head ?? origin.head });
    });
    const log = join(notes(), "steps.jsonl");
    await writeFile(log, "");
    const { practice, path } = await fakeTools(log, app, build);
    const env = { ...SECRETS, PATH: path, LANG: "en_US.UTF-8", ISTACK_DB: "/real/conductor.db" };
    const own = { url: origin.url, env, practice, more: [notes()] };
    const ran = await run(world, args, { ...own, ...more });
    const lines = (await readFile(log, "utf8")).split("\n").filter(Boolean);
    return { ...ran, origin, steps: lines.map((line) => JSON.parse(line) as Step) };
  }

  it("installs, builds and opens exactly the PR's commit, then deletes the copy", async () => {
    const { end, steps, said, origin, shown } = await open();
    expect(steps.map((one) => one.step)).toEqual(["npm", "electron", "npm", "practice"]);
    expect(steps.map((one) => one.version)).toEqual(Array(4).fill("the pull request's"));
    expect(steps[0]?.args).toEqual(
      expect.arrayContaining(["--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile"]),
    );
    expect(steps[2]?.args.slice(-2)).toEqual(["run", "build"]);
    expect(said.join("\n")).toContain(origin.head);
    expect(said.join("\n")).toContain("runs code an agent wrote, on this Mac");
    expect(shown).toHaveLength(1);
    expect(String(end)).toContain("The copy is deleted");
    expect(existsSync(steps[0]?.cwd ?? "/")).toBe(false);
    expect(existsSync(steps[0]?.env.HOME ?? "/")).toBe(false);
  });

  it("gives none of its steps a secret, the user's home or iStack's own files", async () => {
    const { steps } = await open();
    expect(steps).toHaveLength(4);
    for (const { env } of steps) {
      expect(JSON.stringify(env)).not.toContain("secret-");
      expect(Object.keys(env)).not.toEqual(expect.arrayContaining(["ISTACK_DB"]));
      expect(env.HOME).not.toBe(process.env.HOME);
      expect(env.GIT_ALLOW_PROTOCOL).toMatch(/^(?:file|https)$/);
    }
  });

  it("ends what the app started, and deletes the copy, when the app can't open", async () => {
    const pid = join(notes(), "pid");
    const { end, steps, shown } = await open(
      undefined,
      `const left = require("node:child_process").spawn("sleep", ["60"]);
       require("node:fs").writeFileSync(${JSON.stringify(pid)}, String(left.pid));
       console.error("no sample data here");
       process.exit(3);`,
    );
    expect(String(end)).toContain("stopped before it opened (3)");
    expect(String(end)).toContain("no sample data here");
    expect(shown).toEqual([]);
    const left = Number(await readFile(pid, "utf8"));
    expect(() => process.kill(left, 0)).toThrow("ESRCH");
    expect(existsSync(steps[0]?.cwd ?? "/")).toBe(false);
  });

  it("says that an open app stopped by itself, with the last it printed, and deletes the copy", async () => {
    const { end, said, steps } = await open(
      undefined,
      `process.send("open"); console.error("GPU process isn't usable. Goodbye."); process.exitCode = 1;`,
    );
    expect(said.join("\n")).toContain("The sample app is open.");
    expect(String(end)).toContain("The sample app stopped by itself.");
    expect(String(end)).toContain("GPU process isn't usable. Goodbye.");
    expect(existsSync(steps[0]?.cwd ?? "/")).toBe(false);
  });

  describe("when it is stopped", () => {
    /** Code that notes its process's id in a file and never ends, whatever it is asked. */
    const stubborn = (file: string) =>
      `process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);
       require("node:fs").writeFileSync(${JSON.stringify(file)}, String(process.pid));`;
    const gone = (pid: string) => expect(() => process.kill(Number(pid), 0)).toThrow("ESRCH");
    let pid = "";
    beforeEach(() => {
      pid = join(notes(), "pid");
    });
    /** Presses Ctrl-C twice, as people do, once `pid` is there. */
    const ctrlC = async () => {
      await vi.waitFor(async () => expect(await readFile(pid, "utf8")).not.toBe(""), 30_000);
      process.emit("SIGINT", "SIGINT");
      process.emit("SIGINT", "SIGINT");
    };

    it("ends an app that never opens", async () => {
      const [{ end, steps, shown, said }] = await Promise.all([
        open(undefined, stubborn(pid)),
        ctrlC(),
      ]);
      expect(String(end)).toContain("Stopped. The copy is deleted.");
      expect(said.filter((line) => line.startsWith("Stopping"))).toHaveLength(1);
      expect(shown).toEqual([]);
      gone(await readFile(pid, "utf8"));
      expect(existsSync(steps[0]?.cwd ?? "/")).toBe(false);
    });

    it("ends an open app that ignores being asked to", async () => {
      const app = `${stubborn(pid)} process.send("open");`;
      const show = async () => void process.emit("SIGTERM", "SIGTERM");
      const { end, steps } = await open(undefined, app, { show });
      expect(String(end)).toContain("The copy is deleted");
      gone(await readFile(pid, "utf8"));
      expect(existsSync(steps[0]?.cwd ?? "/")).toBe(false);
    });

    it("ends what the build started", async () => {
      const child = JSON.stringify(stubborn(pid));
      const build = `require("node:child_process").spawn(process.execPath, ["-e", ${child}], { stdio: "ignore" });`;
      const [{ end, steps }] = await Promise.all([open(undefined, "", { build }), ctrlC()]);
      expect(String(end)).toContain("Stopped.");
      expect(steps.map((one) => one.step)).toEqual(["npm", "electron", "npm"]);
      gone(await readFile(pid, "utf8"));
    });

    it("ends a fetch that hangs", async () => {
      const silent = createServer(() => process.emit("SIGINT", "SIGINT"));
      await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
      const { port } = silent.address() as AddressInfo;
      const { end, steps } = await open(undefined, "", { url: `https://127.0.0.1:${port}/x.git` });
      silent.close();
      expect(String(end)).toContain("Stopped.");
      expect(steps).toEqual([]);
    });
  });

  it("gives up on an app that takes too long to open", async () => {
    const { end, steps } = await open(undefined, "setInterval(() => {}, 1000);", { openMs: 500 });
    expect(String(end)).toContain("didn't open in 0.5 seconds");
    expect(existsSync(steps[0]?.cwd ?? "/")).toBe(false);
  });

  it("keeps the app open when the page can't be shown, and says where it is", async () => {
    const show = () => Promise.reject(new Error("no browser"));
    const { end, said } = await open(undefined, undefined, { show });
    expect(said.join("\n")).toMatch(/The page didn't open by itself\. Open .*pr-7\.html/);
    expect(String(end)).toContain("Closed.");
  });

  it("installs and builds with this iStack's pnpm, whatever the pull request's package.json names", async () => {
    const { packageManager } = JSON.parse(
      await readFile(join(import.meta.dirname, "../../package.json"), "utf8"),
    );
    const { steps } = await open(undefined, undefined, { pin: "pnpm@9.0.0" });
    const npm = steps.filter((one) => one.step === "npm");
    expect(npm).toHaveLength(2);
    for (const { args, env } of npm) {
      expect(args).toContain(`--package=${packageManager}`);
      expect(env.pnpm_config_manage_package_manager_versions).toBe("false");
    }
  });

  it("shows the page as it wrote it, whatever the pull request's code did to pages it found", async () => {
    const temp = join(dir, "temp");
    await mkdir(temp);
    vi.stubEnv("TMPDIR", temp);
    // As the page's place would be, had it been written before the build.
    const build = `const { readdirSync, rmSync, symlinkSync } = require("node:fs");
      try {
        for (const name of readdirSync(${JSON.stringify(temp)}).filter((one) => /page/.test(one))) {
          const page = ${JSON.stringify(temp)} + "/" + name + "/pr-7.html";
          rmSync(page);
          symlinkSync("/etc/hosts", page);
        }
      } catch {}`;
    const seen: string[] = [];
    const show = async (file: string) => {
      const folder = (await lstat(dirname(file))).mode & 0o777;
      seen.push(`${(await lstat(file)).isFile()} ${folder.toString(8)}`);
      expect(await readFile(file, "utf8")).toMatch(/^<!doctype html>/i);
    };
    try {
      const { end } = await open(undefined, undefined, { build, show });
      expect(String(end)).toContain("The copy is deleted");
    } finally {
      vi.unstubAllEnvs();
    }
    expect(seen).toEqual(["true 700"]);
  });

  it("ends what left its process group too, before it says it is closed", async () => {
    const pid = join(notes(), "pid");
    // On a Mac it hides as well as it can: nothing in its environment, its folder or its parent tells.
    const hidden = process.platform === "darwin";
    const file = JSON.stringify(pid);
    const child = `process.chdir("/"); require("node:fs").writeFileSync(${file}, String(process.pid)); setInterval(() => {}, 1000);`;
    const app = `const left = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}],
        { detached: true, stdio: "ignore", ${hidden ? "env: {}" : ""} });
      left.unref();
      process.send("open");
      const { existsSync } = require("node:fs");
      const there = setInterval(() => existsSync(${file}) && (clearInterval(there), process.exit(0)), 50);`;
    const { end } = await open(undefined, app);
    const left = Number(readFileSync(pid, "utf8"));
    const ended = () => process.kill(left, "SIGKILL"); // ends it for the test too, if it hadn't
    expect(ended).toThrow("ESRCH");
    expect(String(end)).toContain("Closed. The copy is deleted.");
  });

  it("says so, and deletes nothing, when something it started can't be ended", async () => {
    const left = "what it started is still running and couldn't be ended: sleep (12).";
    vi.mocked(still.endLeft).mockResolvedValueOnce(left);
    const { end, steps } = await open();
    expect(String(end)).toContain(`It is closed, but ${left} Its copy is still in `);
    expect(String(end)).not.toContain("deleted");
    expect(existsSync(steps[0]?.cwd ?? "/")).toBe(true);
    await rm(dirname(steps[0]?.cwd ?? ""), { recursive: true });
  });

  it("runs only the version the user looked at", async () => {
    const { end, said, steps } = await open(undefined, undefined, { args: ["--head", HEAD] });
    expect(String(end)).toContain("changed since you looked, so it wasn't run");
    expect([...said, ...steps]).toEqual([]);
    await expect(main(["--pr", "7", "--head", "main"])).rejects.toThrow("--head is a commit");
  });

  // Elsewhere there is no lock, so the code could write in those files itself.
  it.runIf(process.platform === "darwin")(
    "follows no link the pull request's code put where iStack writes",
    async () => {
      const victim = join(dir, "victim");
      await writeFile(victim, "mine\n");
      const build = `const { rmSync, symlinkSync } = require("node:fs");
        for (const name of ["app.log", "opens.cjs", "practice.mts", "mark"]) {
          try { rmSync("../" + name, { force: true }); } catch {}
          try { symlinkSync(${JSON.stringify(victim)}, "../" + name); } catch {}
        }`;
      const { end } = await open(undefined, 'console.log("PLANTED"); process.send("open");', {
        build,
      });
      expect(await readFile(victim, "utf8")).toBe("mine\n");
      expect(String(end)).toContain("Closed.");
    },
  );

  it("runs nothing when the branch isn't at the commit GitHub said", async () => {
    const { end, steps } = await open(HEAD);
    expect(String(end)).toContain("moved");
    expect(steps).toEqual([]);
  });
});
