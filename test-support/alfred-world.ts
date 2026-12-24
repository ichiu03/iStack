// Alfred in tests: an engine over a temp store with him in it, a fake `claude` that answers what the
// test says, and a GitHub kept in a file behind a fake `gh`. Nothing touches ~/.istack or a real repo.
import { execFile, execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { vi } from "vitest";
import { Alfred, type AlfredDeps } from "../engine/src/alfred/alfred.ts";
import { rulesPath } from "../engine/src/alfred/rules.ts";
import { type AlfredState, ROUTES } from "../engine/src/api.ts";
import { ADAPTERS } from "../engine/src/conductor/workers.ts";
import type { Gh } from "../engine/src/gh.ts";
import { startEngine } from "../engine/src/server.ts";
import type { ClaudeTurn } from "./alfred-claude-cli.ts";
import type { GhIssue, GhWorld } from "./alfred-gh-cli.ts";
import { storeAt } from "./starts-world.ts";
import { REGISTRY, type RunWorld, runWorld } from "./worker-fake.ts";

// Each of these tests starts dozens of processes (git, bash, the fake gh and claude): 2 to 3 s alone,
// 4.6 s at worst in 28 runs on a busy Mac, and one went past Vitest's 5 s. Nothing in them waits on a
// clock, so one that hangs still fails.
vi.setConfig({ testTimeout: 20_000 });

export const REPO = "owner/repo";
const LABELS = [
  ...[
    "status:triage",
    "type:docs",
    "type:feature",
    "type:research",
    "risk:low",
    "risk:medium",
    "risk:high",
  ],
  ...["complexity:low", "complexity:medium", "size:S", "size:M"],
];

/** A ticket body that passes the script's checks, with what the test changes in it. */
export function ticketBody(over: Partial<Record<string, string>> = {}): string {
  const sections = {
    ...{ Type: "docs", Goal: "The README says how to start.", Why: "New users get stuck." },
    ...{ "Done criteria": "- [ ] README has a Start section. Check: `grep Start README.md`" },
    ...{ "Files likely touched": "`README.md`", Risk: "low", Complexity: "low", Size: "S" },
    ...over,
  };
  return Object.entries(sections)
    .map(([name, text]) => `### ${name}\n${text}`)
    .join("\n\n");
}

export const drafts = (...titles: string[]) => ({
  ...{ say: "Here is what I drafted.", question: null },
  drafts: titles.map((title) => ({ title, body: ticketBody() })),
});
export const question = (text: string, choices: string[] = ["Yes", "No"]) => ({
  ...{ say: "", question: { text, choices }, drafts: [] },
});
export const issue = (number: number, over: Partial<GhIssue> = {}): GhIssue => ({
  ...{ number, title: `Issue ${number}`, body: ticketBody(), state: "OPEN" },
  labels: ["status:triage", "type:docs", "risk:low", "complexity:low", "size:S"],
  ...over,
});

/** The fakes: `claude`, `gh` and the repo's origin, with a risk rule on `ci/**`. */
export async function fakes(answers: ClaudeTurn[], github: Partial<GhWorld> = {}) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  await mkdir(join(w.checkout, ".istack"));
  const risk = 'levels:\n  high:\n    paths:\n      - "ci/**"\n';
  await writeFile(join(w.checkout, ".istack", "risk.yaml"), risk);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
      cwd: w.checkout,
    });
  git("add", ".");
  git("commit", "-qm", "risk");
  git("push", "-q", "origin", "main");
  for (const name of ["claude-calls.jsonl", "reader-calls.jsonl", "gh-calls.jsonl"])
    await writeFile(file(name), "");
  for (const name of ["claude", "gh"]) {
    const cli = join(import.meta.dirname, `alfred-${name}-cli.ts`);
    const run = [process.execPath, cli, w.dir].map((arg) => JSON.stringify(arg)).join(" ");
    await writeFile(join(w.bin, name), `#!/bin/sh\nexec ${run} "$@"\n`, { mode: 0o755 });
  }
  const readLines = async <T>(name: string) =>
    (await readFile(file(name), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  const answer = (turns: ClaudeTurn[]) => writeFile(file("answers.json"), JSON.stringify(turns));
  /** What the fresh reader of his drafts comes back with. */
  const reader = (turn: ClaudeTurn) =>
    writeFile(file("reader-answers.json"), JSON.stringify([turn]));
  await reader({ answer: { gaps: [] }, usd: 0 });
  const readGithub = async () => JSON.parse(await readFile(file("github.json"), "utf8")) as GhWorld;
  const setGithub = async (change: Partial<GhWorld>) =>
    writeFile(file("github.json"), JSON.stringify({ ...(await readGithub()), ...change }));
  await writeFile(
    file("github.json"),
    JSON.stringify({ issues: [], labels: LABELS, private: false }),
  );
  await setGithub(github);
  await answer(answers);
  return {
    ...{
      w,
      file: (name: string) => join(w.dir, name),
      answer,
      reader,
      github: readGithub,
      setGithub,
    },
    claudeCalls: () => readLines<ClaudeCall>("claude-calls.jsonl"),
    readerCalls: () => readLines<ClaudeCall>("reader-calls.jsonl"),
    /** gh's calls so far, as "issue create" and the like, or whole. */
    ghCalls: () => readLines<{ args: string[]; repo?: string }>("gh-calls.jsonl"),
    /** How often gh was asked to do `command`. */
    count: async (command: string) =>
      (await readLines<{ args: string[] }>("gh-calls.jsonl")).filter(({ args }) =>
        args.join(" ").startsWith(command),
      ).length,
  };
}

export interface ClaudeCall {
  args: string[];
  cwd: string;
  files: string[];
  env: string[];
  stdin: string;
  clone: string[];
}

const ghOf =
  (w: RunWorld): Gh =>
  async (args, signal) =>
    (await promisify(execFile)(join(w.bin, "gh"), args, { env: w.env, signal })).stdout;

/** An engine that answers Alfred's routes, on those fakes. */
export async function alfredWorld(
  answers: ClaudeTurn[],
  { deps = {}, ...github }: Partial<GhWorld> & { deps?: Partial<AlfredDeps> } = {},
) {
  const fake = await fakes(answers, github);
  const { w, file } = fake;
  const shared = {
    ...{ registryFile: REGISTRY, settingsFile: file("settings"), repo: REPO, gh: ghOf(w) },
  };
  const newAlfred = (over: Partial<AlfredDeps> = {}) =>
    new Alfred({
      ...{ ...shared, storeFile: file("conductor.db"), env: w.env, url: w.origin },
      ...{ rulesDir: rulesPath(import.meta.dirname), engineFiles: [file("conductor.db")] },
      ...{ command: join(w.bin, "claude"), agents: ADAPTERS },
      owner: async () => ({ pid: process.pid, started: "" }),
      ...{ ...deps, ...over },
    });
  const alfred = newAlfred();
  const server = await startEngine({
    ...{ ...shared, port: 0, build: "test", alfred },
    ...{ ledgerFile: file("ledger.jsonl"), ticketsFile: file("conductor.db") },
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body?: object, headers: Record<string, string> = {}) => {
    const type = { "content-type": "application/json" };
    const write = { method: "POST", headers: { ...type, ...headers }, body: JSON.stringify(body) };
    const res = await fetch(base + path, body && write);
    return { status: res.status, body: (await res.json()) as AlfredState & { error: string } };
  };
  const state = async () => (await call(ROUTES.alfred)).body;
  /** Posts, then waits until what that started has ended, answering where the request stands. */
  const after = async (path: string, body: object) => {
    const answered = await call(path, body);
    await alfred.idle();
    return { answered, now: await state() };
  };
  const current = async () => {
    const { request, version, question } = await state();
    return { request, version, question: question?.id };
  };
  return {
    ...{ ...fake, gh: shared.gh, alfred, newAlfred, base, call, state, after },
    say: async (text: string) => (await after(ROUTES.alfredSend, { text })).now,
    /** More words about the current request, answering its question if it asked one. */
    more: async (text: string) => {
      const { request, question } = await current();
      return (await after(ROUTES.alfredSend, { text, request, ...(question && { question }) })).now;
    },
    fileIt: async () => {
      const { request, version } = await current();
      return after(ROUTES.alfredFile, { request, version });
    },
    store: <T>(work: Parameters<typeof storeAt<T>>[1]) => storeAt(file("conductor.db"), work),
    async close() {
      await alfred.stop();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}

export type AlfredWorld = Awaited<ReturnType<typeof alfredWorld>>;
