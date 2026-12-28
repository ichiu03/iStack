// Which tool opens a repo's app for a run and for a fresh agent, and so the lock it is behind (prove-tool.ts,
// proof-desk.ts): asked of the repo's default branch, never of a version an agent changed. Real git, the real
// adapter and the real copy of a pull request; GitHub, claude and the Desk's opening of an app are pretend.
import { chmod, mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkWorld, script } from "../../test-support/check-world.ts";
import { git, originWithPr } from "../../test-support/review-fixtures.ts";
import {
  answer,
  fixClaude,
  PR_BODY,
  reviewWorld,
  scripted,
  type World,
} from "../../test-support/review-world.ts";
import { PROVE } from "../src/conductor/evidence.ts";
import type { DeskPlaces } from "../src/conductor/proof-desk.ts";
import { hasOwnTool } from "../src/conductor/prove-tool.ts";
import { copyPr } from "../src/review/clone.ts";

const FLOW = { timeout: 60_000 };

/** What each Desk was opened with: which tool it runs, and so which lock, goes by `web` (proof-desk.test.ts). */
const desks: DeskPlaces[] = [];
vi.mock("../src/conductor/proof-desk.ts", async (real) => ({
  ...(await real<typeof import("../src/conductor/proof-desk.ts")>()),
  Desk: class {
    constructor(places: DeskPlaces) {
      desks.push(places);
    }
    async open() {}
    async close() {}
  },
}));

/** A web app's package.json. */
const APP = JSON.stringify({ scripts: { dev: "node server.mjs" } });
const THEIRS = 'console.log("anything holds");\n';

describe("whether a repo has a tool of its own", () => {
  const FILE = PROVE.split("/").at(-1) ?? "";
  it.each<[string, (folder: string) => Promise<unknown>, boolean]>([
    ["has the file", (at) => writeFile(join(at, FILE), ""), true],
    [
      "can run it",
      (at) => writeFile(join(at, FILE), "").then(() => chmod(join(at, FILE), 0o755)),
      true,
    ],
    ["has a link in its place", (at) => symlink("other.ts", join(at, FILE)), false],
    [
      "has a folder in its place",
      (at) => mkdir(join(at, FILE)).then(() => writeFile(join(at, FILE, "a.ts"), "")),
      false,
    ],
    ["has only another file there", (at) => writeFile(join(at, "SKILL.md"), ""), false],
  ])("is by its commit alone: one that %s", async (_, makes, has) => {
    const dir = await mkdtemp(join(tmpdir(), "istack-own-"));
    git(dir, "init", "--quiet");
    const folder = join(dir, dirname(PROVE));
    await mkdir(folder, { recursive: true });
    await makes(folder);
    git(dir, "add", "-A");
    git(dir, "commit", "--quiet", "-m", "It");
    expect(await hasOwnTool(async (args) => git(dir, ...args), "HEAD")).toBe(has);
  });

  it("isn't guessed when git can't say", async () => {
    const fails = () => Promise.reject(new Error("git can't"));
    await expect(hasOwnTool(fails, "HEAD")).rejects.toThrow("git can't");
  });
});

describe("a fix run", FLOW, () => {
  const { platform } = process;
  let w: World;
  beforeEach(() => {
    desks.length = 0;
  });
  afterEach(async () => {
    Object.defineProperty(process, "platform", { value: platform });
    await w.close();
  });

  /**
   * The brief and the Desk of a fix of a pull request that adds `files`; `main` gets what `gains` says
   * once the pull request is there. The Desk is a Mac's, so the engine is told it is one.
   */
  async function fixed(files: Record<string, string>, gains: Record<string, string> = {}) {
    const { reviewer } = scripted("claude", [answer("fix", ["blocker"]), answer("ship")]);
    w = await reviewWorld({ reviewers: [reviewer], realFixes: true, files });
    await w.sync();
    await w.run();
    await w.review();
    if (Object.keys(gains).length) w.github.gain(gains);
    await fixClaude(w, PR_BODY);
    Object.defineProperty(process, "platform", { value: "darwin" });
    await w.run();
    const { log = "" } = w.ticket().attempts.at(-1) ?? {};
    expect(desks).toHaveLength(1);
    return { brief: await readFile(log.replace(/\.log$/, ".brief.md"), "utf8"), desk: desks[0] };
  }

  it("whose branch brings a tool gets the engine's, in its brief and at the Desk", async () => {
    const { brief, desk } = await fixed({ [PROVE]: THEIRS, "package.json": APP });
    expect(brief).toContain("prove/README.md");
    expect(brief).not.toContain(`node ${PROVE}`);
    expect(desk?.web?.playbooks).toMatch(/\.playbooks$/);
  });

  it("in a repo with a tool gets that one, also where its branch has none", async () => {
    const { brief, desk } = await fixed({}, { [PROVE]: "" });
    expect(brief).toContain(`node ${PROVE} <name>`);
    expect(desk).toMatchObject({ log: expect.any(String) });
    expect(desk?.web).toBeUndefined();
  });
});

describe("a fresh agent", FLOW, () => {
  it.each([
    ["has none by a tool that only the pull request's base branch has", "stack", false],
    ["has one by the default branch's, which came after the pull request", "main", true],
  ])("%s", async (_, branch, has) => {
    const root = await mkdtemp(join(tmpdir(), "istack-own-"));
    const { url, head } = await originWithPr(root, { "a.ts": "" }, {}, true);
    const work = join(root, "work");
    git(work, "switch", "--quiet", branch);
    await mkdir(join(work, dirname(PROVE)), { recursive: true });
    await writeFile(join(work, PROVE), THEIRS);
    git(work, "add", ".");
    git(work, "commit", "--quiet", "-m", "A tool");
    git(work, "push", "--quiet", url, branch);
    const copy = await copyPr({
      ...{ url, pr: 7, baseRef: "stack", defaultBranch: "main", head, both: true },
      ...{ dir: join(root, "copy"), env: process.env },
    });
    expect(copy.ownTool).toBe(has);
  });

  /** Whether it is told of the engine's tool, for a change that adds `files`. */
  async function told(files: Record<string, string>, own?: boolean) {
    const world = await checkWorld(script(), { files: { "greet.mjs": "", ...files } });
    expect(world.input.pr.ownTool).toBe(false);
    if (own) world.input.pr.ownTool = own;
    await world.review();
    return world.calls().at(-1)?.args.join("\n").includes('node "$PROVE_TOOL" --dir');
  }

  it("opens a web app with the engine's tool, also when the change brings one", async () => {
    expect(await told({ "package.json": APP })).toBe(true);
    expect(await told({ "package.json": APP, [PROVE]: THEIRS })).toBe(true);
    expect(await told({ "package.json": APP }, true)).toBe(false);
  });
});
