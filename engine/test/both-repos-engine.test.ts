// The engine as it really runs (engine/src/main.ts) on two repos: the second is turned on, and off, in the
// settings while it runs. A pretend `gh` and `claude` are on its PATH.
import { type ChildProcess, spawn } from "node:child_process";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { isAlive } from "../../test-support/alive.ts";
import { issue, writeWorld } from "../../test-support/github-fake.ts";
import { engineHealth, freePort } from "../../test-support/helpers.ts";
import { askEngine, ON, OWN, ownRegistry, SECOND } from "../../test-support/repo-pair.ts";
import { switchReviews } from "../../test-support/review-world.ts";
import { gitIn } from "../../test-support/run-clone.ts";
import { storeAt } from "../../test-support/starts-world.ts";
import * as fake from "../../test-support/worker-fake.ts";
import { type Board, type ReposView, ROUTES } from "../src/api.ts";

const FLOW = { timeout: 90_000 };
const SOON = { timeout: 30_000 };
const TICKET = 7;

let stopping: (() => Promise<void>) | undefined;
afterEach(() => stopping?.());

/** An engine on `OWN` with a ticket #7, beside a second repo on GitHub with a #7 of its own. */
async function world() {
  const [w, other] = [await fake.runWorld(), await fake.runWorld()];
  const file = (name: string) => join(w.dir, name);
  const origin = (repo: string) => file(`origins/${repo}.git`);
  for (const [repo, { origin: from }] of [
    [OWN, w],
    [SECOND, other],
  ] as const) {
    await mkdir(dirname(origin(repo)), { recursive: true });
    await rename(from, origin(repo));
  }
  for (const [at, repo] of [
    ["own", OWN],
    ["second", SECOND],
  ] as const) {
    await writeWorld(file(`${at}.json`), issue(TICKET, fake.DOCS_TICKET, { title: `Of ${at}` }));
    await writeFile(file(`${at}-prs.json`), "{}");
    await mkdir(file(at));
    await fake.fakeRunGhBin(file(at), file(`${at}.json`), file(`${at}-prs.json`), repo);
  }
  const gh = `#!/bin/sh
case "$*" in
  "api repos/${SECOND}") echo '{"permissions":{"push":true}}' ;;
  "api repos/${SECOND}/commits?per_page=1" | "api repos/${SECOND}/contents/pnpm-lock.yaml") echo '[]' ;;
  *${SECOND}*) exec '${file("second/gh")}' "$@" ;;
  *) exec '${file("own/gh")}' "$@" ;;
esac
`;
  await writeFile(join(w.bin, "gh"), gh, { mode: 0o755 });
  await writeFile(file("agents.yaml"), switchReviews(await ownRegistry(), false));
  await copyFile(join(dirname(fake.REGISTRY), "prices.yaml"), file("prices.yaml"));
  await writeFile(file("settings"), "");
  await w.plan({ [TICKET]: ["held-pr"] });
  const port = await freePort();
  const env = {
    ...fake.engineEnv(w, port),
    ISTACK_REMOTE_URL: origin("{repo}"),
    ISTACK_REGISTRY: file("agents.yaml"),
  };
  const engine: ChildProcess = spawn(
    process.execPath,
    [join(import.meta.dirname, "..", "src", "main.ts")],
    { env, stdio: ["ignore", "ignore", "pipe"] },
  );
  const said: string[] = [];
  engine.stderr?.on("data", (text) => said.push(String(text)));
  stopping = async () => {
    const all = [engine.pid as number, ...(await w.pids())];
    for (const pid of all.filter(isAlive)) process.kill(pid, "SIGKILL");
  };
  await expect.poll(() => engineHealth(port), SOON).toMatchObject({ pid: engine.pid });
  const get = async <T>(path: string) => (await askEngine(port, "GET", path)).body as T;
  const post = (path: string, body: object = {}) => askEngine(port, "POST", path, body);
  const attempts = (repo: string) => storeAt(file("conductor.db"), (s) => s.attempts(repo, TICKET));
  const shown = async (repo: string) =>
    (await get<Board>(`${ROUTES.conductorBoard}?repo=${repo}`)).tickets?.[0];
  // By its address, which an engine from before it had one answers too: with an error, and no repos.
  const repos = async () =>
    (await get<Partial<ReposView>>("/repos")).repos?.map(({ repo, on }) => [repo, on]);
  return { w, file, origin, engine, post, attempts, shown, repos, said: () => said.join("") };
}

it(
  "takes up a repo that is turned on while it runs, and lets go of it when it is turned off",
  FLOW,
  async () => {
    const e = await world();
    expect(await e.repos()).toEqual([[OWN, true]]);
    await e.post(ROUTES.conductorSync);
    await e.post(ROUTES.conductorRoute);
    await writeFile(e.file("settings"), ON);
    // Its tickets come by themselves: no window asks for them.
    await expect.poll(async () => (await e.shown(SECOND))?.title, SOON).toBe("Of second");
    for (const repo of [OWN, SECOND]) {
      const version = (await e.shown(repo))?.waiting?.version;
      const yes = { repo, number: TICKET, version, start: true };
      expect(await e.post(ROUTES.conductorApprove, yes)).toMatchObject({ status: 200 });
    }
    await expect.poll(async () => (await e.w.calls()).length, SOON).toBe(2);
    const running = [OWN, SECOND].map((repo) => e.attempts(repo));
    expect(running).toMatchObject([[{ outcome: "running" }], [{ outcome: "running" }]]);
    await writeFile(e.file("settings"), `repo.${SECOND}=off\n`);
    await expect.poll(e.repos, SOON).toEqual([
      [OWN, true],
      [SECOND, false],
    ]);
    await writeFile(`${e.file("plan.json")}.go`, "");
    await expect
      .poll(() => [OWN, SECOND].map((repo) => e.attempts(repo)[0]?.outcome), SOON)
      .toEqual(["pr", "pr"]);

    for (const [at, repo] of [
      ["own", OWN],
      ["second", SECOND],
    ] as const) {
      const branch = `istack/${TICKET}/claude-code/1`;
      expect(JSON.parse(await readFile(e.file(`${at}-prs.json`), "utf8"))).toEqual({
        [branch]: 107,
      });
      expect(gitIn(e.origin(repo), "show", `${branch}:change-${TICKET}.md`)).toBe("a change");
    }
    const rows = async () => {
      const lines = (await readFile(e.file("ledger.jsonl"), "utf8").catch(() => "")).split("\n");
      return lines.filter(Boolean).map((line) => JSON.parse(line).repo ?? OWN);
    };
    await expect.poll(async () => (await rows()).sort(), SOON).toEqual([SECOND, OWN]);

    // And it ends as it always did, with nothing of either left running.
    const ended = new Promise((done) => e.engine.once("exit", done));
    e.engine.kill("SIGTERM");
    expect(await ended).toBe(0);
  },
);
