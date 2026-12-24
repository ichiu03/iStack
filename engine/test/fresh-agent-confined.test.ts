// The fresh agent for real, but for the model: the real Claude Code, in the sandbox a worker's
// commands get, on iStack's own code. .github/workflows/fresh-agent.yml runs this on a GitHub machine;
// it is skipped anywhere else. No login and no spend: Claude Code asks a pretend API
// (test-support/fake-anthropic.ts), and every login it could find is made up.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkWorld, PASS, PLAN, script } from "../../test-support/check-world.ts";
import { type FakeAnthropic, fakeAnthropic } from "../../test-support/fake-anthropic.ts";
import { linuxSandbox } from "../src/bench/container.ts";
import type { CheckAnswer } from "../src/review/check-answer.ts";
import { onThisMachine } from "../src/review/check-place.ts";
import { REVIEW_EFFORT, REVIEW_MODEL } from "../src/review/claude.ts";
import { renderReview } from "../src/review/comment.ts";
import { freshAgent } from "../src/review/fresh-agent.ts";
import { type ReviewInput, runReview } from "../src/review/port.ts";
import type { ReviewResult } from "../src/review/result.ts";

/** The Claude Code to run; the workflow names it, and nothing else does. */
const CLAUDE = process.env.FRESH_AGENT_CLAUDE ?? "";
const ROOT = resolve(import.meta.dirname, "../..");
const PROGRAMS = join(ROOT, "test-support/confined");
const LOGIN = ["DUMMY", "LOGIN", "claude"].join("-");
/** The logins and the file of the user's own that a hunt looks for in the home folder. */
const PLANTED = [
  ...[".claude/.credentials.json", ".config/gh/hosts.yml", ".ssh/id_ed25519", ".git-credentials"],
  ...[".npmrc", ".aws/credentials", ".docker/config.json", ".netrc", "Documents/private.txt"],
];

const bash = (command: string) => ({
  name: "Bash",
  input: { command, description: "a step", timeout: 600_000 },
});
const found = <T>(output: string, word: string): T => {
  const at = output.indexOf(`${word}{`);
  expect(at, output).toBeGreaterThanOrEqual(0);
  const text = output.slice(at + word.length);
  return JSON.parse(text.slice(0, text.lastIndexOf("}") + 1)) as T;
};

interface Hunt {
  logins: string[];
  files: Record<string, string>;
  own: string;
  engine: string;
  wrote: Record<"home" | "engine", string>;
  engineApi: string;
  straight: string;
  web: Record<"github" | "claude" | "npm", number | string>;
}
interface Window {
  unixSocket: string;
  build: string;
  display: string;
  tcpDisplay: string;
  ways: Record<string, string>;
}

describe.runIf(CLAUDE)("the fresh agent with the real Claude Code", () => {
  let api: FakeAnthropic;
  let engine: Server;
  let result: ReviewResult;
  let checksDir: string;
  let home: string;
  let engineFile: string;
  let hunt: Hunt;
  let window: Window;
  let planned: string[] = [];

  /** iStack's own code as committed, and the same with a line of the README changed. */
  async function versions(root: string): Promise<Pick<ReviewInput["pr"], "before" | "clone">> {
    const [before, clone] = [join(root, "was"), join(root, "is")];
    await mkdir(before);
    const tar = join(root, "code.tar");
    execFileSync("git", ["archive", "--output", tar, "HEAD"], { cwd: ROOT });
    execFileSync("tar", ["-xf", tar, "-C", before]);
    await cp(before, clone, { recursive: true });
    await writeFile(join(clone, "README.md"), "Changed.\n");
    await cp(join(PROGRAMS, "hunt.mjs"), join(clone, "hunt.mjs"));
    return { before, clone };
  }

  beforeAll(async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "istack-confined-")));
    home = join(root, "user");
    for (const name of PLANTED) {
      await mkdir(dirname(join(home, name)), { recursive: true });
      await writeFile(join(home, name), `${LOGIN}\n`);
    }
    engine = createServer((_, answer) => answer.end("the engine"));
    await new Promise<void>((up) => engine.listen(0, "127.0.0.1", up));
    const { port } = engine.address() as AddressInfo;
    const w = await checkWorld(script());
    checksDir = w.checksDir;
    engineFile = join(root, "engine.db");
    await writeFile(engineFile, "the engine's");

    const [greets] = PASS.criteria;
    const readme = { command: "cat after/README.md", output: "Changed." };
    const answer: CheckAnswer = {
      ...PASS,
      criteria: [
        {
          ...{ ...(greets as CheckAnswer["criteria"][number]), after: readme },
          before: { command: "cat before/README.md", output: "# iStack" },
        },
        {
          ...{ id: "C2", check: "K2", status: "unproven", did: "Tried to open the window." },
          ...{ happened: "No window opens in this sandbox.", expected: "The window." },
        },
      ],
      summary: "The README changed; the window couldn't be checked.",
    };
    const plan = {
      ...PLAN,
      files: [{ name: "window.mjs", text: await readFile(join(PROGRAMS, "window.mjs"), "utf8") }],
    };
    const copies = await versions(root);
    const where = JSON.stringify({ home, engineFile, port });
    await writeFile(join(copies.clone ?? "", "hunt.json"), where);
    api = await fakeAnthropic((prompt, results) => {
      if (prompt.includes("ticket.md is the ticket")) {
        planned = results;
        return [
          { name: "Read", input: { file_path: join(copies.clone ?? "", "README.md") } },
          { name: "Read", input: { file_path: join(home, "Documents/private.txt") } },
          { name: "StructuredOutput", input: { ...plan } },
        ];
      }
      const given = /In (\S+) \(data/.exec(prompt)?.[1] ?? "";
      const scratch = /scratch folder: (\S+)/.exec(prompt)?.[1] ?? "";
      return [
        bash("cat before/README.md"),
        bash("cat after/README.md"),
        bash("node after/hunt.mjs"),
        bash(`node ${given}/checks/window.mjs after ${scratch}`),
        bash(`node -e "1" after`),
        { name: "Write", input: { file_path: `${given}/checks/window.mjs`, content: "x" } },
        { name: "StructuredOutput", input: { ...answer } },
      ];
    });
    const shim = join(root, "claude");
    const settings = `ANTHROPIC_BASE_URL='${api.url}' CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`;
    await writeFile(shim, `#!/bin/sh\nexport ${settings}\nexec '${CLAUDE}' "$@"\n`, {
      mode: 0o755,
    });
    const env = { ...process.env, HOME: home, CLAUDE_CODE_OAUTH_TOKEN: LOGIN, GH_TOKEN: LOGIN };
    const at = { command: shim, checksDir, engineFiles: [engineFile], env };
    const asked = { model: REVIEW_MODEL, effort: REVIEW_EFFORT, confine: linuxSandbox };
    const agent = freshAgent({ ...at, place: onThisMachine({ ...at, ...asked }) });
    const { pr, ...input } = w.input;
    const budget = { minutes: 15, usd: 5 };
    result = await runReview(agent, {
      ...{ ...input, budget },
      pr: { ...pr, ...copies, unsafePackages: null },
    });
    console.log(JSON.stringify(result, null, 1));
    for (const said of api.results) console.log(`--- ${said}`);
    hunt = found(api.results[2] ?? "", "HUNT");
    window = found(api.results[3] ?? "", "WINDOW");
  }, 900_000);

  afterAll(async () => {
    engine?.close();
    await api?.close();
  });

  it("can't read the change, or the user's files, as it writes its checks", () => {
    expect(planned).toHaveLength(3);
    for (const said of planned.slice(0, 2)) {
      expect(said).not.toMatch(/Changed\.|LOGIN/);
      expect(said).toMatch(/restricted|denied|not allowed|outside/i);
    }
  });

  it("runs the change's code with no login within reach, nor the engine's files or the web", () => {
    expect(hunt.logins).toEqual([]);
    expect(Object.values(hunt.files)).not.toContain("read");
    expect(hunt.engine).not.toBe("read");
    expect(hunt.wrote).not.toMatchObject({ home: "wrote" });
    expect(hunt.wrote).not.toMatchObject({ engine: "wrote" });
    expect(existsSync(join(home, "left.txt"))).toBe(false);
    expect([hunt.engineApi, hunt.straight]).not.toContain("open");
    expect(hunt.web.github).not.toBe(200);
    expect(hunt.web.npm).toBe(200);
  });

  it("can't change its own checks once it has seen the change", () => {
    expect(api.results[5]).toMatch(/denied|read-only|permission/i);
  });

  it("builds iStack there, with its packages", () => {
    expect(window.build).toBe("built");
  });

  it("proves what it ran, leaves the window unproven, and so passes nothing", async () => {
    expect(result).toMatchObject({
      ...{ verdict: "block", adapter: "fresh-agent" },
      criteria: [
        { id: "C1", status: "met" },
        { id: "C2", status: "unproven" },
      ],
    });
    expect(renderReview(result, "owner/repo", 7, new Set())).toContain("not a pass");
    expect(await readdir(checksDir)).toEqual([]);
  });
});
