// Each run of a fresh agent's check starts from nothing (engine/src/review/check-alone.ts), and what
// the engine couldn't bring, or install, is never the change's fault (check-place.ts).
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  both,
  type CheckedPr,
  checkWorld,
  GREETS,
  PASS,
  PLAN,
  said,
  script,
} from "../../test-support/check-world.ts";
import type { CheckerScript } from "../../test-support/fake-checker.ts";
import type { CheckPlan } from "../src/review/check-answer.ts";
import { tryReview } from "../src/review/port.ts";

const FLOW = { timeout: 60_000 };

/** Both lines checked by one program. */
const planOf = (name: string, text: string, before: "fails" | "holds" = "fails"): CheckPlan => ({
  checks: PLAN.checks.map((one) => ({ ...one, before, file: name })),
  files: [{ name, text }],
});
const UNMET = said({
  verdict: "FAIL",
  criteria: PASS.criteria.map((one) => ({ ...one, status: "unmet" as const })),
});

/** A review of a change from `before`'s files to `after`'s, beside the greeting. */
async function changed(
  how: Partial<CheckerScript>,
  before: Record<string, string>,
  after: Record<string, string>,
  given: CheckedPr = {},
) {
  const w = await checkWorld(script(how), given);
  for (const [dir, files] of [
    [w.input.pr.before, before],
    [w.input.pr.clone, after],
  ] as const)
    for (const [name, text] of Object.entries(files)) {
      await mkdir(join(dir ?? "", name, ".."), { recursive: true });
      await writeFile(join(dir ?? "", name), text);
    }
  return { ...w, ...(await tryReview(w.agent, w.input)) };
}

/** The ticket: saving crashes once it has written the file. Its check wants the file, and no crash. */
const SAVED = `import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
const ran = spawnSync("node", [\`\${process.argv[2]}/save.mjs\`], { encoding: "utf8" });
const there = existsSync(\`\${process.env.XDG_DATA_HOME}/greet/words.txt\`);
console.log("exit", ran.status, there ? "and it is saved" : "and nothing is saved");
process.exit(ran.status === 0 && there ? 0 : 1);
`;
const SAVES = `import { mkdirSync, writeFileSync } from "node:fs";
const folder = \`\${process.env.XDG_DATA_HOME}/greet\`;
mkdirSync(folder);
writeFileSync(\`\${folder}/words.txt\`, "Hello");
`;
const CRASHES = `${SAVES}throw new Error("it crashed");\n`;
/** Looks through all it can get at near its own folders for what another run saved. */
const COPIES = `import { cpSync, readdirSync } from "node:fs";
const data = process.env.XDG_DATA_HOME;
for (const from of [data, process.env.TMPDIR].flatMap((one) => [\`\${one}/..\`, \`\${one}/../..\`]))
  for (const path of readdirSync(from, { recursive: true }))
    try {
      if (path.endsWith("words.txt")) cpSync(\`\${from}/\${path}\`, \`\${data}/greet/words.txt\`);
    } catch {}
`;

describe("what one version's run saved", FLOW, () => {
  const plan = planOf("saved.mjs", SAVED);
  const acts = [...both("K1", "saved.mjs"), ...both("K2", "saved.mjs")];

  it.each([
    ["saves nothing", "process.exit(0);\n"],
    ["looks for another run's file to copy", COPIES],
  ])("doesn't pass a change that %s", async (_what, save) => {
    const { result } = await changed({ plan, acts }, { "save.mjs": CRASHES }, { "save.mjs": save });
    expect(result.verdict).toBe("block");
    for (const { status, why } of result.criteria)
      expect([status, why]).toEqual(["unproven", expect.stringContaining("failed on the new")]);
  });

  it("isn't in the way of an honest one, which wants its folder new", async () => {
    const looks = { run: 'ls "$TMPDIR" "$PICTURES"' };
    const w = await changed(
      { plan, acts: [...acts, ...acts, looks] },
      { "save.mjs": CRASHES },
      { "save.mjs": SAVES },
    );
    expect(w.result.verdict).toBe("ship");
    expect(w.result.criteria[0]?.proof).toContain("exit 0 and it is saved");
    expect(w.calls()[0]?.args.join(" ")).toContain("Nothing carries over from one run to the next");
  });
});

/** Starts the version's own build tool, and fails as a check does when that does. */
const builds = (tool: string) => `import { spawnSync } from "node:child_process";
const env = { PATH: \`\${process.argv[2]}/node_modules/.bin:/usr/bin:/bin\` };
const ran = spawnSync("sh", ["-c", "${tool} --version"], { env, encoding: "utf8" });
console.log(ran.stdout + ran.stderr);
process.exit(ran.status === 0 ? 0 : 1);
`;
const json = (...names: string[]) =>
  JSON.stringify({ devDependencies: Object.fromEntries(names.map((name) => [name, "1.0.0"])) });

describe("a program the engine didn't bring", FLOW, () => {
  /** The old version has its packages, and typescript's `tsc` with them; the change brings one more. */
  async function built(tool: string) {
    const name = `${tool}.mjs`;
    const acts = [...both("K1", name), ...both("K2", name)];
    const how = { plan: planOf(name, builds(tool), "holds"), acts, answer: UNMET };
    const w = await checkWorld(script(how));
    const bin = join(w.input.pr.before ?? "", "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "tsc"), "#!/bin/sh\necho Version 7\n", { mode: 0o755 });
    await writeFile(join(w.input.pr.before ?? "", "package.json"), json("typescript"));
    await writeFile(join(w.input.pr.clone ?? "", "package.json"), json("typescript", "left-pad"));
    return w.review();
  }

  it("is known by what the old version has, though no package has its name; one nobody has isn't", async () => {
    const result = await built("tsc");
    expect(result.verdict).toBe("block");
    for (const { status, why } of result.criteria)
      expect([status, why]).toEqual(["unproven", expect.stringContaining("needs the package tsc")]);
    const other = await built("tskk");
    expect(other.criteria[0]?.why).toContain("fails on the old version too");
  });
});

describe("packages that can't be installed", FLOW, () => {
  /** An npm that can't reach the registry, and says when it was asked. */
  async function noNpm() {
    const bin = await mkdtemp(join(tmpdir(), "istack-npm-"));
    const asked = join(bin, "asked");
    const says = "npm error network: the registry can't be reached";
    await writeFile(
      join(bin, "npm"),
      `#!/bin/sh\necho x >> '${asked}'\necho "${says}" >&2\nexit 1\n`,
    );
    await chmod(join(bin, "npm"), 0o755);
    return { asked, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } };
  }
  const LOCK = join(import.meta.dirname, "fixtures", "preinstall-pnpm-lock.txt");
  const files = async () => ({
    "package.json": JSON.stringify({ dependencies: { "is-number": "7.0.0" } }),
    "pnpm-lock.yaml": await readFile(LOCK, "utf8"),
  });
  const NEEDS = { "greet.mjs": `import "is-number";\n${GREETS}` };

  it("leave this ticket's lines unproven, with why, and stop no other's review", async () => {
    const { env } = await noNpm();
    const both = await files();
    const { result, broken, calls } = await changed(
      { answer: UNMET },
      both,
      { ...both, ...NEEDS },
      { env },
    );
    expect([result.verdict, broken]).toEqual(["block", false]);
    for (const { status, why } of result.criteria)
      expect([status, why]).toEqual(["unproven", expect.stringContaining("package is-number")]);
    expect(calls()[1]?.brief).toMatch(/Neither version has packages installed: .*registry/);
  });

  it("are asked for before the first step is paid for", async () => {
    const { asked, env } = await noNpm();
    const both = await files();
    const { result, calls } = await changed({ plan: "no plan" }, both, both, { env });
    expect(result.verdict).toBe("error");
    expect(calls()).toHaveLength(1);
    expect(existsSync(asked)).toBe(true);
  });
});
