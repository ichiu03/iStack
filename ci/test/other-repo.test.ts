// The checks in `ci/` for a repo that isn't iStack's: a private one, whose pull requests only the job's token can
// fetch, with a web app's own folders and tests of its pages (`.tsx`), and perhaps no required checks.
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "../../test-support/ledger-fixtures.ts";
import { blame, checksOn, type Get } from "../broke-main.ts";
import { githubClient, gitIn, isOwnRepo } from "../github.ts";
import { withSwitches } from "../new-tests/breaks.ts";
import { focusedLines, imports, testCalls } from "../new-tests/syntax.ts";
import type { GitHub } from "../proof-comment.ts";
import { protectedChanges, runGuard, TRIGGER_WORKFLOW, unwatched } from "../test-guard.ts";
import { judged, VITEST } from "./new-tests-repo.ts";

const SECOND = "octo/second";
const TOKEN = "ghs_pretend";
const LOGIN = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");

/** Serves a folder as GitHub does a private repo: to nobody without the login, whose headers it notes. */
const SERVER = `
const { createServer } = require("node:http");
const { appendFileSync, readFileSync } = require("node:fs");
const [, root, log] = process.argv;
createServer((req, res) => {
  const said = req.rawHeaders.filter((_, i, all) => /^authorization$/i.test(all[i - 1] ?? ""));
  appendFileSync(log, JSON.stringify(said) + "\\n");
  if (said.length !== 1 || said[0] !== "basic ${LOGIN}") return res.writeHead(401).end();
  try { res.end(readFileSync(root + new URL(req.url, "http://x").pathname)); }
  catch { res.writeHead(404).end(); }
}).listen(0, "127.0.0.1", function () { console.log(this.address().port); });
`;

describe("the guard in a private repo", { timeout: 60_000 }, () => {
  let dir: string;
  let server: ReturnType<typeof spawn>;
  let site: { server: string; repo: string };
  const at = (name: string) => join(dir, name);
  const own = (where: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-C", at(where), "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { encoding: "utf8", stdio: "pipe" },
    ).trim();
  const asked = async () =>
    (await readFile(at("log"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);

  beforeEach(async () => {
    dir = await tempDir();
    await writeFile(at("log"), "");
    await mkdir(at("octo"));
    own("octo", "init", "-q", "--bare", "-b", "main", "second");
    execFileSync("git", ["clone", "-q", at("octo/second"), at("work")], { stdio: "pipe" });
    server = spawn(process.execPath, ["-e", SERVER, dir, at("log")]);
    const port = await new Promise((done) => server.stdout?.once("data", done));
    site = { server: `http://127.0.0.1:${String(port).trim()}`, repo: SECOND };
    await commit({ "src/App.test.tsx": "expect(1).toBe(1);\n", "src/a.ts": "a();\n" });
    own("work", "push", "-q", "origin", "HEAD:refs/heads/main");
    execFileSync("git", ["clone", "-q", at("octo/second"), at("runner")], { stdio: "pipe" });
    own("runner", "remote", "set-url", "origin", `${site.server}/${SECOND}`);
  });
  afterEach(() => void server.kill());

  async function commit(files: Record<string, string>) {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(at(`work/${path}`)), { recursive: true });
      await writeFile(at(`work/${path}`), text);
    }
    own("work", "add", "-A");
    own("work", "commit", "-qm", "work");
    return own("work", "rev-parse", "HEAD");
  }
  /** Its pull request 7, as GitHub serves it. */
  async function pushed(files: Record<string, string>) {
    const head = await commit(files);
    own("work", "push", "-q", "origin", "HEAD:refs/pull/7/head");
    own("octo/second", "update-server-info");
    return head;
  }
  /** What the guard says of it, run as the workflow runs it. */
  async function verdict(head: string, isOwn = false) {
    const repo = { full_name: SECOND };
    const pull = {
      ...{ number: 7, state: "open", base: { ref: "main" } },
      head: { sha: head, ref: "work", repo },
    };
    const run = { head_sha: head, event: "pull_request", path: TRIGGER_WORKFLOW };
    const said: { state: string }[] = [];
    const github = {
      get: async (path: string) => {
        if (path.endsWith("/actions/runs/1")) return { ...run, head_repository: repo };
        return path.includes("/pulls") ? [pull] : [];
      },
      send: async (_method: string, _path: string, body: unknown) => {
        said.push(body as { state: string });
      },
    } as unknown as GitHub;
    const git = gitIn(at("runner"), { site, token: TOKEN });
    const log = await runGuard(github, site, 1, git, undefined, isOwn);
    return { state: said.at(-1)?.state, log };
  }

  it("fetches the change with the job's token, and holds the repo's tests alone", async () => {
    const fine = await verdict(await pushed({ "src/App.tsx": "a();\n", "src/a.ts": "b();\n" }));
    expect(fine).toMatchObject({ state: "success", log: expect.stringContaining("No existing") });
    const held = await verdict(await pushed({ "src/App.test.tsx": "expect(1).toBeDefined();\n" }));
    expect(held).toMatchObject({
      ...{ state: "failure", log: expect.stringContaining('"src/App.test.tsx"') },
    });
    expect(held.log).not.toContain("App.tsx");
  });

  it("goes by whose repo it is when the workflow runs it", async () => {
    const head = await pushed({ "src/App.tsx": "a();\n" });
    const repo = { full_name: SECOND };
    const answers = {
      "/actions/runs/1": {
        ...{ head_sha: head, event: "pull_request", path: TRIGGER_WORKFLOW, head_repository: repo },
      },
      "/pulls": [
        { number: 7, state: "open", base: { ref: "main" }, head: { sha: head, ref: "work", repo } },
      ],
    };
    const fetches = `const answers = Object.entries(${JSON.stringify(answers)});
globalThis.fetch = async (url) => Response.json(answers.find(([path]) => url.includes(path))?.[1] ?? []);`;
    await writeFile(at("github.mjs"), fetches);
    own("runner", "remote", "set-url", "origin", at("octo/second"));
    const script = join(import.meta.dirname, "../run-test-guard.ts");
    const log = execFileSync(process.execPath, ["--import", at("github.mjs"), script], {
      ...{ cwd: at("runner"), encoding: "utf8" },
      env: {
        ...{ ...process.env, GITHUB_API_URL: "https://api.github.com", GITHUB_TOKEN: TOKEN },
        ...{ GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: SECOND, RUN_ID: "1" },
      },
    });
    // In iStack no check reads a page, so adding one waits for the label.
    expect(log).toContain("No existing");
  });

  it("sends the token once, for a fetch alone, and tells it to nobody", async () => {
    const head = await pushed({ "src/b.ts": "b();\n" });
    const key = `http.${site.server}/.extraheader`;
    own("runner", "config", key, "AUTHORIZATION: basic bGVmdDpieSBjaGVja291dA=="); // a checkout's
    const git = gitIn(at("runner"), { site, token: TOKEN });
    git(["fetch", "-q", "origin", "refs/pull/7/head"]);
    expect(git(["rev-parse", "FETCH_HEAD"]).trim()).toBe(head);
    expect(new Set((await asked()).map((said) => said.join()))).toEqual(
      new Set([`basic ${LOGIN}`]),
    );
    expect(git(["config", "--get-all", key])).not.toContain(LOGIN);
    // A failed one's message ends up in the pull request's status.
    let failed = "";
    try {
      git(["fetch", "-q", "origin", "refs/pull/8/head"]);
    } catch (error) {
      failed = `${error}${(error as { stderr: string }).stderr}`;
    }
    expect(failed).toContain("refs/pull/8/head");
    expect([failed.includes(TOKEN), failed.includes(LOGIN)]).toEqual([false, false]);
  });

  it("knows whose repo it judges, and takes it for iStack's when it can't tell", async () => {
    const registry = (text: string) => writeFile(at(".istack/agents.yaml"), text);
    expect(isOwnRepo(SECOND, dir)).toBe(true); // no registry there
    await mkdir(at(".istack"));
    await registry("version: 1\nrepo: octo/iStack # its own\n");
    expect(["octo/istack", "octo/iStack", SECOND].map((one) => isOwnRepo(one, dir))).toEqual([
      ...[true, true, false],
    ]);
    for (const line of ["repo:", 'repo: "octo/istack"', "repo: octo"]) {
      await registry(`version: 1\n${line}\nagents:\n`);
      expect(isOwnRepo(SECOND, dir)).toBe(true);
    }
  });
});

describe("what the guard holds in a repo that isn't iStack's", () => {
  const z = (...rows: string[][]) => rows.map((row) => `${row.join("\0")}\0`).join("");
  const held = (rows: string[][]) => protectedChanges(z(...rows)).map(({ paths }) => paths[0]);

  it("is every test by its name, and nothing of an app's own for iStack's folders", () => {
    const tests = ["src/App.test.tsx", "src/a.spec.ts", "tests/App.spec.tsx", "src/a.test.ts"];
    tests.push("src/__snapshots__/App.test.tsx.snap"); // what such a test expects
    const others = [
      ...["src/App.tsx", "src/risk.ts", "src/latest.tsx", "src/inspect.ts", "index.html"],
      ...["packages/engine/src/registry.ts", "src/engine/risk.ts", "src/spec.ts", "src/test.tsx"],
    ];
    expect(held([...tests, ...others].map((path) => ["M", path]))).toEqual(tests);
    const added = (paths: string[], isOwn: boolean) =>
      unwatched(z(...paths.map((path) => ["A", path])), [], isOwn).map(({ paths: [one] }) => one);
    expect(added(others, false)).toEqual([]);
    expect(added(["node_modules/a.ts", "src/a.d.ts", "src/.a.css"], false)).toHaveLength(3);
    expect(added(["src/App.tsx"], true)).toEqual(["src/App.tsx"]); // in iStack no check reads it
  });
});

describe("a branch GitHub requires no checks on", () => {
  /** GitHub, where `rules` answers what is asked of the branch, and `job` ended so on a commit. */
  const github = (rules: () => unknown, ended: Record<string, string>, job = "check"): Get => {
    const runOn = (sha: string, event: string) => ({
      ...{ id: Number(sha), path: "ci.yml", head_sha: sha, event },
      ...{ head_branch: "main", status: "completed" },
    });
    const done = { id: 1, status: "completed", steps: [{}], name: job }; // as of a job that ran
    const reads: [RegExp, (...found: string[]) => unknown][] = [
      [/^rules\//, rules],
      [
        /head_sha=(\w+)&event=(\w+)/,
        (sha = "", event = "") => ({ workflow_runs: [runOn(sha, event)] }),
      ],
      [/runs\/(\d+)\/jobs/, (id = "") => ({ jobs: [{ ...done, conclusion: ended[id] }] })],
      [
        /^commits\/(\w+)$/,
        (sha) => ({
          ...{ sha, parents: sha === "3" ? [{ sha: "1" }, { sha: "2" }] : [] },
          commit: { tree: { sha }, committer: { date: "" } },
        }),
      ],
    ];
    return async <T>(path: string) => {
      const [pattern, answer] = reads.find(([one]) => one.test(path)) ?? [];
      return answer?.(...(pattern?.exec(path) ?? []).slice(1)) as T;
    };
  };
  const ON = { sha: "3", branch: "main", event: "push" } as const;
  const upgrade = () => {
    const why = "Upgrade to GitHub Pro or make this repository public to enable this feature.";
    throw new Error(`gh: ${why} (HTTP 403)`);
  };

  it("is judged by `check`, so a merge that broke it is blamed, also where it can have no rules", async () => {
    for (const rules of [() => [], () => [{ type: "deletion" }], upgrade]) {
      const get = github(rules, { 1: "success", 2: "failure", 3: "failure" });
      expect(await checksOn(get, ON)).toMatchObject({ state: "red", unrequired: true });
      expect((await blame(get, ON)).verdict).toBe("broke");
      expect((await checksOn(get, { ...ON, sha: "1" })).state).toBe("green");
    }
  });

  it("is known as one a plan has no rules for by the guard's own client too", async () => {
    const message = "Upgrade to GitHub Pro or make this repository public to enable this feature.";
    const client = githubClient("https://api.github.com", TOKEN, (async (url: string) =>
      url.includes("/rules/")
        ? Response.json({ message }, { status: 403 })
        : Response.json({ workflow_runs: [] })) as typeof fetch);
    const get: Get = (path) => client.get(`/repos/${SECOND}/${path}`);
    expect(await checksOn(get, ON)).toMatchObject({ state: "none", unrequired: true });
  });

  it("is unknown when no such job ran, or nobody can say what it requires", async () => {
    const other = await checksOn(
      github(() => [], { 3: "failure" }, "test"),
      ON,
    );
    expect(other).toMatchObject({
      ...{ state: "unknown", unrequired: true, todo: expect.stringContaining('named "check"') },
    });
    const limited = () => {
      throw new Error("gh: API rate limit exceeded (HTTP 403)");
    };
    await expect(checksOn(github(limited, { 3: "failure" }), ON)).rejects.toThrow("rate limit");
  });
});

describe("new tests of a page", () => {
  const PAGE = `import { it } from "vitest";
import { Page } from "../src/page.tsx";
it("draws", () => { expect(<Page name="it's" />).toBeDefined(); });
it.only("alone", () => { expect(<p>Don't</p>).toBeDefined(); });
`;

  it("are read as any others, elements and all", () => {
    expect(focusedLines(PAGE, "a.test.tsx")).toEqual([4]);
    expect(testCalls(PAGE, "a.test.tsx").length).toBeGreaterThan(0);
    expect(imports(PAGE, "a.test.tsx").length).toBe(1);
    // In plain TypeScript the same sign is a type's.
    expect(focusedLines("const a = <any>b;\nit.only('t', f);\n", "a.test.ts")).toEqual([2]);
    const page = `export const Page = () => <p>Hi</p>;\nexport const name = () => "x";\n`;
    expect(withSwitches(page, "src/page.tsx", 1, "/s").breaks).toHaveLength(2);
  });

  it("must fail without the page they are of", { timeout: 90_000 }, async () => {
    const config = {
      "vitest.config.ts": 'export default { test: { include: ["test/**/*.test.{ts,tsx}"] } };\n',
      "tsconfig.build.json": JSON.stringify({
        compilerOptions: {
          rootDir: ".",
          outDir: "dist",
          module: "nodenext",
          types: [],
          jsx: "react",
        },
        include: ["src"],
      }),
    };
    const h = `/** @jsxRuntime classic\n * @jsx h */\n`;
    const pr = await judged(
      { ...config, "src/h.ts": "export const h = (...all: any[]) => ({ $$typeof: 1, all });\n" },
      {
        "src/page.tsx": `${h}import { h } from "./h.ts";\nexport const Page = () => <p>Don't</p>;\n`,
        "test/page.test.tsx": `${h}${VITEST}import { h } from "../src/h.ts";
import { Page } from "../src/page.tsx";
it("draws", () => { expect((Page() as any)?.all.at(-1)).toBe("Don't"); });
it("draws anything", () => { Page(); expect(<p>Don't</p>).toBeDefined(); });
`,
        "test/only.test.tsx": `${h}${VITEST}import { h } from "../src/h.ts";
it.only("focused", () => { expect(<p>Don't</p>).toBeDefined(); });
`,
      },
    );
    expect(pr.said("draws")).toMatch(/^ok: .* fails once the code is broken: src\/page/);
    expect(pr.said("draws anything")).toMatch(/still passes with this PR.s own code broken/);
    expect(pr.said("focused")).toMatch(/^FAILED: Proves nothing yet: it is focused with \.only/);
  });
});
