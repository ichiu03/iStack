// Two repos in one engine's home, a private one and iStack's public one: a marker in the private one's ticket,
// code, log, draft and rough version is in nothing that goes to the public one, nor in what any agent on that
// is told; and what those agents may not read holds every place it is kept in (engine/src/kept-places.ts).
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { issue, question, REPO, ticketBody } from "../../test-support/alfred-world.ts";
import { world as onGithub, issue as ticket } from "../../test-support/github-fake.ts";
import { written } from "../../test-support/problems-world.ts";
import { seedProblem } from "../../test-support/review-seed.ts";
import { answer, ReviewGithub, scripted, switchReviews } from "../../test-support/review-world.ts";
import { callCopy } from "../../test-support/rough-claude.ts";
import { type RoughWorld, roughWorld } from "../../test-support/rough-world.ts";
import { commitFiles } from "../../test-support/run-clone.ts";
import {
  DOCS_TICKET,
  fakeRunGh,
  REGISTRY,
  type RunWorld,
  runWorld,
} from "../../test-support/worker-fake.ts";
import { Alfred } from "../src/alfred/alfred.ts";
import { rulesPath } from "../src/alfred/rules.ts";
import { type ApprovalQueue, ROUTES } from "../src/api.ts";
import { Reviews } from "../src/conductor/reviews.ts";
import { Runner } from "../src/conductor/run.ts";
import { ADAPTERS } from "../src/conductor/workers.ts";
import type { Gh } from "../src/gh.ts";
import { everyPlace } from "../src/kept-places.ts";
import { apart, guarded } from "../src/private-names.ts";
import { readRepos } from "../src/repos.ts";
import { startEngine } from "../src/server.ts";

const SECOND = "octo/second";
const MARKER = "zq-marker-7731";
/** What would show that something of the private repo came along: the marker or its name. */
const PRIVATE = new RegExp(`${MARKER}|octo.{1,3}second`, "i");
const FLOW = { timeout: 120_000 };

/** Each repo as GitHub has it, and the workers' `claude`; the home and the other agents are `x`'s. */
let x: RoughWorld;
let ours: RunWorld;
let theirs: RunWorld;
let github: ReviewGithub;
/** What gh was asked, by the repo it was about. */
let asked: Record<string, string[][]>;
let runner: Runner;
let closing: (() => Promise<void>)[];

beforeEach(async () => {
  closing = [];
  x = await roughWorld();
  [ours, theirs] = [await runWorld(), await runWorld()];
  await writeFile(x.file("settings"), `repo.${SECOND}=on\n`);
  const registry = switchReviews(await readFile(REGISTRY, "utf8"), true);
  await writeFile(x.file("agents.yaml"), registry.replace(/^repo: .*$/m, `repo: ${REPO}`));
  await commitFiles(theirs.checkout, [["secret.md", `The code: ${MARKER}\n`]]);
  execFileSync("git", ["-C", theirs.checkout, "push", "-q", "origin", "main"]);
  github = new ReviewGithub(ours.origin, ours.prsFile);
  const seven = { ...ticket(7, DOCS_TICKET), body: ticketBody({ Why: `For ${MARKER}.` }) };
  asked = { [REPO]: github.calls, [SECOND]: [] };
  const second = fakeRunGh(() => onGithub(seven), theirs.prsFile, asked[SECOND], SECOND);
  const both: Gh = (args) => {
    if (args.join(" ").includes(".visibility")) return Promise.resolve("private\n");
    if (args.join(" ") === `api repos/${REPO}`) return Promise.resolve('{"private":false}');
    return args.join(" ").includes(SECOND) ? second(args) : github.gh(args);
  };
  const names = apart(both, () => readRepos(x.file("settings"), REPO));
  runner = new Runner({
    ...paths(),
    ...{ storeFile: x.file("conductor.db"), claudeProjects: ours.claudeProjects },
    ...{ prices: async () => ({}) as never, env: ours.env, sandbox: true },
    gh: guarded(both, names),
    isolation: {
      ...{ mirrorsDir: x.file("mirrors"), workDir: x.file("work"), apart: names },
      remote: (repo) => (repo === SECOND ? theirs : ours).origin,
    },
    timing: { minuteMs: 60_000, tickMs: 50, graceMs: 300, fetchMs: 20_000, scanRetryMs: 10 },
  });
  closing.push(async () => {
    await runner.stopAll();
    await runner.idle();
  });
});
afterEach(async () => {
  for (const close of closing.reverse()) await close();
  await x.close();
});

const paths = () => ({
  ...{ registryFile: x.file("agents.yaml"), settingsFile: x.file("settings") },
  ledgerFile: x.file("ledger.jsonl"),
});
const denied = () => everyPlace({ ...paths(), ticketsFile: x.file("conductor.db") });

/** #7 of the repo, from the user's yes to its pull request. */
async function runs(repo: string) {
  const server = await startEngine({
    ...{ ...paths(), port: 0, ticketsFile: x.file("conductor.db"), repo, build: "test" },
    gh: runner.deps.gh,
    dispatch: { runner, places: { workDir: x.file("work"), runsDir: x.file("runs") } },
  });
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const post = async (path: string, body: object = {}) => {
    const headers = { "content-type": "application/json" };
    const res = await fetch(at + path, { method: "POST", headers, body: JSON.stringify(body) });
    expect(res.status, await res.clone().text()).toBe(200);
  };
  try {
    await post(ROUTES.conductorSync);
    await post(ROUTES.conductorRoute);
    const queue = (await (await fetch(at + ROUTES.conductorQueue)).json()) as ApprovalQueue;
    const version = queue.awaiting_approval.find(({ number }) => number === 7)?.version;
    await post(ROUTES.conductorApprove, { repo, number: 7, version });
    await post(ROUTES.conductorDispatch, { repo, number: 7 });
    await runner.idle();
  } finally {
    await new Promise((done) => server.close(done));
  }
  const [attempt] = x.store((s) => s.attempts(repo, 7));
  expect(attempt).toMatchObject({ outcome: "pr" });
  return attempt as NonNullable<typeof attempt>;
}

/** An agent's report on #7 of the repo, drafted by Alfred, and a rough version a call asked for. */
async function drafted(repo: string, words: string) {
  x.store((s) => {
    const key = { repo, number: 8, title: words, body: ticketBody() };
    seedProblem(s, key, x.w.dir, words);
  });
  const url = (repo === SECOND ? theirs : ours).origin;
  const problems = x.problemsOf({ ...{ repo, own: REPO, url, engineFiles: denied() } });
  await problems.poll();
  await problems.idle();
  await problems.poll();
  const rough = x.engine({ ...{ repo, own: REPO, url, engineFiles: denied() } });
  x.call.copy = await callCopy(x.file(`copy-${words}`), repo);
  await x.ask("--build", words, `Which one, for ${words}?`);
  await x.look(rough);
}

/** Every file under `dir` that has the marker or the private repo's name in it, or in its path. */
async function holding(dir: string): Promise<string[]> {
  const all = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = all.filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));
  const held = files.map(async (file) =>
    PRIVATE.test(file.slice(dir.length)) || PRIVATE.test(await readFile(file, "latin1"))
      ? [file]
      : [],
  );
  return (await Promise.all(held)).flat();
}

it(
  "nothing of the private repo reaches the public one, or what its agents are told or may read",
  FLOW,
  async () => {
    await x.setGithub({ issues: [issue(8)] });
    await x.answer([
      { answer: written({}, { Goal: `Fix ${MARKER}.` }) },
      { answer: written({}, { Goal: "Fix ours." }) },
      { answer: question("Which page?") },
    ]);
    const { log } = await runs(SECOND);
    await appendFile(log, `It printed ${MARKER}\n`);
    await drafted(SECOND, MARKER);
    // It is where it belongs: each place, and what a call about the private repo hears.
    const home = x.w.dir;
    const kept = await holding(home);
    for (const place of ["conductor.db", "mirrors/octo", "runs/octo", "calls/octo/second/rough.md"])
      expect(
        kept.some((file) => file.startsWith(x.file(place))),
        place,
      ).toBe(true);
    const says = async (name: string) => (await x.script(name, [])).said;
    expect(await says("agent-drafts.sh")).toContain(`Fix ${MARKER}`);
    expect(await says("rough.sh")).toContain(MARKER);
    const [workersBefore, before] = [await ours.calls(), await x.claudeCalls()];
    expect(JSON.stringify(workersBefore)).toContain(MARKER);
    const roughBefore = (await x.claude.calls()).length;

    // Now all of the same on the public one, with a ticket of the same number, a review and a request.
    const attempt = await runs(REPO);
    const checker = scripted("claude", [answer("ship")]);
    const reviews = new Reviews({ runner, repo: REPO, reviewers: [checker.reviewer] });
    closing.push(() => reviews.stop());
    await reviews.poll();
    await reviews.idle();
    expect(checker.seen).toHaveLength(1);
    await drafted(REPO, "ours");
    const alfred = new Alfred({
      ...{ ...paths(), storeFile: x.file("conductor.db"), repo: REPO, own: REPO, url: ours.origin },
      ...{ gh: runner.deps.gh, env: x.w.env, command: join(x.w.bin, "claude"), agents: ADAPTERS },
      ...{ rulesDir: rulesPath(import.meta.dirname), engineFiles: denied() },
      owner: async () => ({ pid: process.pid, started: "" }),
    });
    closing.push(() => alfred.stop());
    await alfred.send({ text: "The start page looks odd." });
    await alfred.idle();

    // What went to GitHub for it: every call, every object pushed.
    expect(asked[REPO]?.length).toBeGreaterThan(5);
    expect(JSON.stringify([asked[REPO], github.comments])).not.toMatch(PRIVATE);
    const objects = join(home, "..", `${home.split("/").at(-1)}-pushed`);
    await mkdir(objects, { recursive: true });
    const dump = "git cat-file --batch-all-objects --batch";
    await writeFile(join(objects, "all"), execFileSync("sh", ["-c", dump], { cwd: ours.origin }));
    expect(await holding(objects)).toEqual([]);

    // What its agents were told: the builder, the reviewer, Alfred with its drafts, request and rough version.
    // Which folders they may not read is the one place the private repo's name is in, and has to be.
    const told = ({ args, ...rest }: { args: string[] }) => ({
      ...rest,
      args: args.filter((_, i) => !/^--(settings|disallowed-?tools)$/i.test(args[i - 1] ?? "")),
    });
    const workers = (await ours.calls()).slice(workersBefore.length);
    const [alfreds, roughs] = [
      (await x.claudeCalls()).slice(before.length),
      await x.claude.calls(),
    ];
    expect([workers.length, alfreds.length, roughs.length - roughBefore]).toEqual([1, 2, 1]);
    const all = [...workers, ...alfreds, ...roughs.slice(roughBefore)].map(told);
    expect(JSON.stringify([all, checker.seen])).not.toMatch(PRIVATE);
    // And what a call about it hears, from its own files.
    for (const name of ["agent-drafts.sh", "rough.sh"]) {
      expect(await says(name)).toContain(name === "rough.sh" ? "ours" : "Fix ours");
      expect(await says(name)).not.toMatch(PRIVATE);
    }

    // What none of them may read holds every file with something of the private repo in it.
    const under = (places: string[]) => (file: string) =>
      places.some((place) => file === place || file.startsWith(`${place}/`));
    // The fakes keep what they were asked, and the private repo's own copies, in the same folder.
    const real = (file: string) =>
      !/\/(?:[\w-]*calls\.jsonl|copy-[^/]+\/.*|rough-turns\/.*|answers\.json|drafts\/.*)$/.test(
        file,
      );
    const now = (await holding(home)).filter(real);
    expect(now.length).toBeGreaterThan(8);
    expect(now.filter((file) => !under(denied())(file))).toEqual([]);
    const settings = workers[0]?.args[(workers[0]?.args.indexOf("--settings") ?? 0) + 1] ?? "";
    const { denyRead } = JSON.parse(settings).sandbox.filesystem as { denyRead: string[] };
    expect(now.filter((file) => !under(denyRead)(file))).toEqual([]);
    for (const own of [attempt.worktree, attempt.log]) expect(under(denyRead)(own)).toBe(false);
  },
);
