// Each run of a fresh agent's check starts from nothing (engine/src/review/check-alone.ts), and what
// the engine couldn't bring, or install, is never the change's fault (check-place.ts).
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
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

/** The same of a program that saves where it is run. */
const HERE = SAVED.replace(/existsSync\(`.*`\)/, 'existsSync("notes.json")');
const SAVES_HERE = `import { writeFileSync } from "node:fs";
writeFileSync("notes.json", "Hello", { flag: "wx" });
`;

describe("what one version's run saved where it was run", FLOW, () => {
  const plan = planOf("here.mjs", HERE);
  const acts = [...both("K1", "here.mjs"), ...both("K2", "here.mjs")];
  const before = { "save.mjs": `${SAVES_HERE}throw new Error("it crashed");\n` };

  it("doesn't pass a change that saves nothing", async () => {
    const { result } = await changed({ plan, acts }, before, { "save.mjs": "process.exit(0);\n" });
    expect(result.verdict).toBe("block");
    expect(result.criteria[0]?.why).toContain("failed on the new version");
  });

  it("isn't in the way of an honest one, which wants its file new", async () => {
    const twice = { plan, acts: [...acts, ...acts] };
    const { result, calls } = await changed(twice, before, { "save.mjs": SAVES_HERE });
    expect(result.verdict).toBe("ship");
    expect(calls()[0]?.args.join(" ")).toContain("A version's own folder isn't");
  });
});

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
  /** The old version has its packages, and typescript's `tsc` with them; the change lists `now`. */
  async function built(tool: string, now: string[], brought: boolean) {
    const name = `${tool}.mjs`;
    const acts = [...both("K1", name), ...both("K2", name)];
    const how = { plan: planOf(name, builds(tool), "holds"), acts, answer: UNMET };
    const w = await checkWorld(script(how));
    const { before = "", clone } = w.input.pr;
    for (const dir of brought ? [before, clone ?? ""] : [before]) {
      const bin = join(dir, "node_modules", ".bin");
      await mkdir(bin, { recursive: true });
      await writeFile(join(bin, "tsc"), "#!/bin/sh\necho Version 7\n", { mode: 0o755 });
    }
    await writeFile(join(before, "package.json"), json("typescript"));
    await writeFile(join(clone ?? "", "package.json"), json(...now));
    return w.review();
  }

  it("is no failure of the change, though no package has its name; one nobody has is", async () => {
    const result = await built("tsc", ["typescript", "left-pad"], false);
    expect(result.verdict).toBe("block");
    for (const { status, why } of result.criteria)
      expect([status, why]).toEqual(["unproven", expect.stringContaining(NONE_HERE)]);
    const other = await built("tskk", ["typescript"], true);
    expect(other.criteria[0]?.why).toContain("fails on the old version too");
  });
});

const NONE_HERE = "it failed on a version with none of its packages here";

describe("packages that can't be installed", FLOW, () => {
  /** An npm that does `what` in place of its work. */
  async function npmThat(what: string) {
    const bin = await mkdtemp(join(tmpdir(), "istack-npm-"));
    await writeFile(join(bin, "npm"), `#!/bin/sh\n${what}\n`, { mode: 0o755 });
    return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  }
  const offline = () => npmThat(`echo "npm error: the registry can't be reached" >&2; exit 1`);
  const LOCK = join(import.meta.dirname, "fixtures", "preinstall-pnpm-lock.txt");
  const lock = async () => ({ "pnpm-lock.yaml": await readFile(LOCK, "utf8") });
  const LISTS = { "package.json": JSON.stringify({ dependencies: { "is-number": "7.0.0" } }) };
  /** Fails on `greet.mjs` without a word of why. */
  const QUIET = `import { spawnSync } from "node:child_process";
const ran = spawnSync("node", [\`\${process.argv[2]}/greet.mjs\`]);
console.log(ran.status === 0 ? "it greets" : "it doesn't greet");
process.exit(ran.status === 0 ? 0 : 1);
`;
  const NEEDS = { "greet.mjs": `import "is-number";\n${GREETS}` };

  it.each(["low", "medium"])(
    "leave this ticket's lines unproven, with why, before a step is paid for: %s risk",
    async (risk) => {
      const files = { ...(await lock()), ...LISTS };
      const given = { env: await offline(), risk };
      const { result, broken, calls } = await changed({}, files, { ...files, ...NEEDS }, given);
      expect([result.verdict, broken, result.costUsd]).toEqual(["block", false, 0]);
      const why = expect.stringMatching(/^Neither version has packages installed: .*registry/);
      for (const line of result.criteria)
        expect([line.status, line.why]).toEqual(["unproven", why]);
      expect(result.summary).toContain("Nothing was run, and nothing was spent.");
      expect(calls()).toEqual([]);
    },
  );

  it.each([
    ["an install that failed", true, NONE_HERE],
    ["a lockfile the change changed", false, "The packages of this change couldn't be installed"],
  ])(
    "make no failure the change's, though it doesn't say what it lacked: %s",
    async (_how, same, said) => {
      const plan = planOf("quiet.mjs", QUIET);
      const acts = [...both("K1", "quiet.mjs"), ...both("K2", "quiet.mjs")];
      // The old version lists none, so there is something to run all the same.
      const before = same ? await lock() : {};
      const after = { ...(await lock()), ...LISTS, ...NEEDS };
      const given = { env: await offline() };
      const { result } = await changed({ plan, acts, answer: UNMET }, before, after, given);
      expect(result.verdict).toBe("block");
      for (const { status, why } of result.criteria)
        expect([status, why]).toEqual(["unproven", expect.stringContaining(said)]);
    },
  );

  it("cost nothing when they take all the time there is, and stop no other's review", async () => {
    const files = { ...(await lock()), ...LISTS };
    const w = await checkWorld(script(), { env: await npmThat("sleep 60") });
    for (const [name, text] of Object.entries(files))
      await writeFile(join(w.input.pr.before ?? "", name), text);
    const input = { ...w.input, budget: { minutes: 0.02, usd: 4 } };
    const { result, broken } = await tryReview(w.agent, input);
    expect([result.verdict, result.costUsd, broken]).toEqual(["error", 0, false]);
    expect(result.summary).toContain("took over 0.02 min");
    expect(w.calls()).toEqual([]);
  });
});
