// Alfred's rules: one copy, shared with the /alfred skill, that reaches the packaged app, where it sits
// inside app.asar and only this process can read it.
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { placeScript, RULE_FILES, readRules, rulesPath } from "../src/alfred/rules.ts";

const root = resolve(import.meta.dirname, "../..");
const skill = join(root, ".claude/skills/alfred");

it("the packaged app carries every file he reads", async () => {
  const { build } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  for (const name of RULE_FILES) expect(build.files).toContain(`.claude/skills/alfred/${name}`);
});

it("the rules are found from the sources, from dist/ and inside app.asar", async () => {
  expect(rulesPath(join(root, "engine/src"))).toBe(skill);
  const app = join(await mkdtemp(join(tmpdir(), "istack-asar-")), "app.asar");
  const engine = join(app, "dist/engine/src");
  await mkdir(engine, { recursive: true });
  await writeFile(join(app, "package.json"), "{}");
  expect(rulesPath(engine)).toBe(join(app, ".claude/skills/alfred"));
});

it("the script and the schema it reads are copied out, to be run from there", async () => {
  const dir = join(await mkdtemp(join(tmpdir(), "istack-rules-")), "rules");
  const script = await placeScript(await readRules(skill), dir);
  expect(script).toBe(join(dir, "file-drafts.sh"));
  expect((await readdir(dir)).sort()).toEqual(["file-drafts.sh", "ticket-schema.md"]);
  for (const name of await readdir(dir)) {
    expect(await readFile(join(dir, name), "utf8")).toBe(await readFile(join(skill, name), "utf8"));
  }
});
