// A pull request of a web app in another repo, to try for real (engine/test/try-web.test.ts and
// e2e/try-web.spec.ts): a local repository standing in for GitHub, a pretend gh that knows it, and a pretend
// `open` that notes what the user's browser would be given. No browser, and nothing on the network.
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { issue, writeWorld } from "./github-fake.ts";
import { greenWorld, type PrWorld, TICKET_BODY } from "./pr-fake.ts";
import { originWithPr } from "./review-fixtures.ts";
import { windowGhBin } from "./window-gh-cli.ts";
import { FAKE_LOGIN, REGISTRY } from "./worker-fake.ts";

export const WEB_REPO = "owner/web";
export const VERSION = "the pull request's own version";

/** The app: its version and its data on its page, and at /about what it was run with. */
const SERVER = `import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
const data = existsSync("data.txt") ? readFileSync("data.txt", "utf8") : "no data";
const about = () => JSON.stringify({ env: process.env, cwd: process.cwd(), pid: process.pid });
const server = createServer(({ url }, answer) => {
  answer.setHeader("content-type", "text/html");
  answer.end(url === "/about" ? about() : "<title>Web</title><h1>${VERSION}</h1><p>" + data + "</p>");
});
server.listen(Number(process.env.PORT), "localhost", () => console.log("up on " + process.env.PORT));
`;
/** The script that makes its sample data, and an account to sign in with. */
const SEED = `import { writeFileSync } from "node:fs";
writeFileSync("data.txt", "a made-up entry");
console.log("Sign in as <sam@example.com>, password: sample");
`;

/** What its package.json says, with `more` in place of any of it. */
export const packageJson = (more: object = {}): string =>
  JSON.stringify({
    ...{ name: "web", type: "module", scripts: { dev: "node server.mjs", seed: "node seed.mjs" } },
    ...{ istack: { seed: "seed" }, ...more },
  });

/**
 * Its PR, #7 of WEB_REPO if not said: where git fetches it, and what GitHub says of it. `main` is the
 * package.json of its default branch, an earlier one of the app's if not said; null when that has none.
 */
export async function webPull(
  dir: string,
  more: object = {},
  files: Record<string, string> = {},
  {
    repo = WEB_REPO,
    number = 7,
    main = packageJson(),
  }: { repo?: string; number?: number; main?: string | null } = {},
) {
  const text = packageJson(more);
  const all = { "server.mjs": SERVER, "seed.mjs": SEED, "package.json": text, ...files };
  const origin = await originWithPr(dir, all);
  origin.git("update-ref", `refs/pull/${number}/head`, origin.head);
  const green = greenWorld(repo);
  const own = { state: "OPEN", isCrossRepository: false, author: { login: FAKE_LOGIN } };
  const pr = { ...green.pr, number, headRefOid: origin.head, files: [{ path: "server.mjs" }] };
  const world: PrWorld = {
    ...{ ...green, mainPackageJson: main ?? undefined, packageJson: text, pr: { ...pr, ...own } },
    runs: green.runs.map((run) => ({ ...run, head_sha: origin.head })),
  };
  return { url: origin.url, head: origin.head, world };
}

/** Puts a pretend `open` in `bin`; answers what it was given so far. */
async function openBin(bin: string): Promise<() => string[]> {
  const log = join(bin, "opened");
  const script = `#!/bin/sh\necho "$1" >> ${JSON.stringify(log)}\n`;
  await writeFile(join(bin, "open"), script, { mode: 0o755 });
  return () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : []);
}

/** All an engine needs to try PR #7 of the app for real, everything of the user's in `dir`. */
export async function webTry(
  dir: string,
  more: object = {},
  files: Record<string, string> = {},
  main?: string | null,
) {
  const { url, head, world } = await webPull(dir, more, files, { main });
  const at = (name: string) => join(dir, name);
  for (const name of ["bin", "home", "tmp"]) await mkdir(at(name));
  await writeFile(at("proof.json"), JSON.stringify(world));
  const ticket = { ...issue(7, ["status:triage"]), body: TICKET_BODY };
  await writeWorld(at("issues.json"), ticket);
  const github = { issues: at("issues.json"), prs: at("prs.json"), proof: at("proof.json") };
  await windowGhBin(at("bin"), github, WEB_REPO);
  const registry = (await readFile(REGISTRY, "utf8")).replace(/^repo: .*$/m, `repo: ${WEB_REPO}`);
  await writeFile(at("agents.yaml"), registry);
  const env = {
    PATH: `${at("bin")}:${process.env.PATH}`,
    ...{ HOME: at("home"), TMPDIR: at("tmp") },
    ...{ ISTACK_DB: at("conductor.db"), ISTACK_LEDGER: at("ledger.jsonl") },
    ...{ ISTACK_SETTINGS: at("settings"), ISTACK_ENGINE_PORT: "1" },
    ...{ ISTACK_REGISTRY: at("agents.yaml"), ISTACK_REMOTE_URL: url },
    ...{ GH_TOKEN: "secret-gh", CLAUDE_CODE_OAUTH_TOKEN: "secret-claude", MY_KEY: "secret-key" },
  };
  return {
    ...{ env, head, bin: at("bin"), opened: await openBin(at("bin")) },
    /** What is left of its copies. */
    copies: async () => (await readdir(at("tmp"))).filter((name) => name.startsWith("try-")),
  };
}
