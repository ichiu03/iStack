// Trying a pull request (engine/src/try) on a fake GitHub, a local repository standing in for it, and
// a fake npm that records what the copy's install and build are given. Nothing here opens the app,
// a browser, or anything on the network.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { greenWorld, HEAD, type PrWorld, prFakeGh } from "../../test-support/pr-fake.ts";
import { originWithPr } from "../../test-support/review-fixtures.ts";
import type { Gh } from "../src/gh.ts";
import { readFacts } from "../src/review/facts.ts";
import { main, type TryDeps } from "../src/try/cli.ts";
import { NO_NOTES, parseNotes } from "../src/try/notes.ts";
import { readPictures } from "../src/try/pictures.ts";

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
afterEach(() => rm(dir, { recursive: true, force: true }));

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

/** A fake npm (pnpm is run through it) and practice; each adds what it was given to `log`. */
async function fakeTools(log: string, app: string) {
  const bin = join(dir, "bin");
  await mkdir(bin);
  const record = (name: string) =>
    `require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify({ step: ${JSON.stringify(name)}, args: process.argv.slice(2), cwd: process.cwd(), env: process.env, version: require("node:fs").readFileSync("version.txt", "utf8") }) + "\\n");`;
  const electron = JSON.stringify(record("electron"));
  const npm = `#!${process.execPath}
${record("npm")}
const { mkdirSync, writeFileSync } = require("node:fs");
mkdirSync("node_modules/electron", { recursive: true });
writeFileSync("node_modules/electron/install.js", ${electron});
`;
  await writeFile(join(bin, "npm"), npm, { mode: 0o755 });
  const practice = join(dir, "practice.cjs");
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

describe("opening the app", { timeout: 60_000 }, () => {
  /** A repository with PR #7, and the command run on it with secrets around it. */
  async function open(head?: string, app = 'process.send("open");') {
    const files = {
      "version.txt": "the pull request's",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "package.json": JSON.stringify({ type: "commonjs", packageManager: "pnpm@12.29.0" }),
    };
    const origin = await originWithPr(dir, files);
    const world = openWorld((one) => {
      Object.assign(one.pr, { number: 7, headRefOid: head ?? origin.head });
    });
    const log = join(dir, "steps.jsonl");
    await writeFile(log, "");
    const { practice, path } = await fakeTools(log, app);
    const env = { ...SECRETS, PATH: path, LANG: "en_US.UTF-8", ISTACK_DB: "/real/conductor.db" };
    const ran = await run(world, [], { url: origin.url, env, practice });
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
    const pid = join(dir, "pid");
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

  it("runs nothing when the branch isn't at the commit GitHub said", async () => {
    const { end, steps } = await open(HEAD);
    expect(String(end)).toContain("moved");
    expect(steps).toEqual([]);
  });
});
