// The tool that proves a change to a web app (engine/src/prove), as a run of a repo with none of its own
// gets it: a whole copy it can't change, named in its brief, which works there. What it does with an app is
// in e2e/prove-web.spec.ts.
import { readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { PROVE } from "../src/conductor/evidence.ts";
import { evidenceIn } from "../src/conductor/evidence-kept.ts";
import { opensApp, placeTool, toolDir } from "../src/conductor/prove-tool.ts";
import { provingSkill } from "../src/work-skills.ts";

const folder = () => mkdtemp(path.join(tmpdir(), "istack-tool-"));

describe("the copy a run gets", () => {
  it("is whole, can't be changed, and needs nothing outside it", async () => {
    const dir = await folder();
    await placeTool(dir);
    const names = (await readdir(toolDir(dir))).sort();
    const from = await readdir(path.join(import.meta.dirname, "../src/prove"));
    expect(names).toEqual([...from, "package.json"].sort());
    for (const name of names) {
      const file = path.join(toolDir(dir), name);
      expect((await stat(file)).mode & 0o777).toBe(0o400);
      if (!name.endsWith(".ts")) continue;
      // Types are gone once node runs it.
      const code = (await readFile(file, "utf8")).replace(/^import type [\s\S]*?;$/gm, "");
      for (const [, needs = ""] of code.matchAll(/^(?:import|export) [^;]*? from "([^"]+)";$/gm))
        expect(needs).toMatch(/^(node:[\w/]+|\.\/[\w-]+\.ts)$/);
    }
  });
});

describe("the app it opens", () => {
  const withFiles = async (files: Record<string, string>) => {
    const dir = await folder();
    for (const [name, text] of Object.entries(files)) {
      await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
      await writeFile(path.join(dir, name), text);
    }
    return dir;
  };
  const json = (more: object) => ({ "package.json": JSON.stringify(more) });

  it.each<[string, Record<string, string>, boolean]>([
    ["has a script dev", json({ scripts: { dev: "vite" } }), true],
    ["has a script start", json({ scripts: { start: "node ." } }), true],
    ["names its own", json({ scripts: { web: "x" }, istack: { script: "web", port: 3000 } }), true],
    ["names one it doesn't have", json({ scripts: { dev: "x" }, istack: { script: "a" } }), false],
    ["names no port", json({ scripts: { dev: "x" }, istack: { port: 80 } }), false],
    ["has only tests", json({ scripts: { test: "vitest" } }), false],
    ["has no scripts", json({}), false],
    ["has a package.json that is none", { "package.json": "null" }, false],
    ["has none", {}, false],
    ["has a tool of its own", { ...json({ scripts: { dev: "x" } }), [PROVE]: "" }, false],
  ])("is one whose repo %s: %#", async (_, files, opens) => {
    expect(opensApp(await withFiles(files), PROVE in files)).toBe(opens);
  });

  it("is none by a package.json that is a link", async () => {
    const [to, dir] = [await withFiles(json({ scripts: { dev: "x" } })), await folder()];
    await symlink(path.join(to, "package.json"), path.join(dir, "package.json"));
    expect(opensApp(dir, false)).toBe(false);
  });
});

describe("the skill that proves a change", () => {
  it.each<[string, string[], string | null]>([
    ["is the one named so", ["verify-shop"], ".claude/skills/verify-shop"],
    ["is none of several", ["verify-shop", "verify-admin"], null],
    ["is none of another name", ["deploy", "how-to-verify"], null],
  ])("%s", (_, names, skill) => {
    const paths = names.flatMap((name) => [
      `.claude/skills/${name}/SKILL.md`,
      `.claude/skills/${name}/features/SKILL.md`,
    ]);
    expect(provingSkill(["package.json", ...paths])).toBe(skill);
  });
});

let world: CloudWorld | undefined;
afterEach(() => world?.close());

/**
 * An agent that finds the tool where its brief says, runs it, and asks for its pull request. The pretend
 * GitHub machine's /home/agent is the folder its outbox is in.
 */
const AGENT = `tool=$(printf '%s\\n' "$brief" | sed -n 's/.*then \`\\(node "[^"]*prove.ts"\\) <name>.*/\\1/p' | head -1 | sed "s#/home/agent#$(dirname "$box")#")
eval "$tool sums --run node -p '6 * 7'"
echo page > page.md; commit 'Page'
echo 'Its title' > "$box/pr-title.txt"; echo 'Its body' > "$box/pr-body.md"
echo '{"type":"result","subtype":"success","is_error":false}'`;

it.each([
  ["on GitHub's machines", true],
  ["on this Mac", false],
])(
  "a run %s finds it where its brief says, and shows its work with it",
  { timeout: 60_000 },
  async (_, cloud) => {
    world = await cloudWorld({ script: AGENT });
    if (!cloud) writeFileSync(world.file("settings"), "");
    await world.sync();
    await world.approve();
    await world.go();
    const log = world.attempts()[0]?.log ?? "";
    const brief = readFileSync(log.replace(/\.log$/, ".brief.md"), "utf8");
    expect(brief).toContain("prove/README.md");
    expect(brief).not.toContain(PROVE);
    const evidence = evidenceIn(world.file("evidence"));
    expect(await evidence.of(KEY)).toMatchObject([
      {
        shown: [{ name: "sums", ok: true, steps: [{ line: 'node -p "6 * 7"', answer: "exit 0" }] }],
      },
    ]);
    const file = await evidence.file({ ...KEY, attempt: 1 }, "sums", "output.txt");
    expect(String(file)).toContain("\n42\n");
  },
);
