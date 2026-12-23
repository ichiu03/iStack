// `node engine/src/try/cli.ts --pr <n>`: try a pull request. It opens that exact version of the app
// with sample data, and one page that says what changed, what to click, what is proven and what the
// user has to decide. `--page-only` makes just the page and runs none of the pull request's code.
// Only reads GitHub. See docs/architecture.md, "Trying a pull request".
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { runCli } from "../cli-run.ts";
import { type Gh, runGh } from "../gh.ts";
import { readRepo, registryPath } from "../registry.ts";
import { doneCheck } from "../review/done-check.ts";
import { readFacts } from "../review/facts.ts";
import { appCopy, type Copy, type Opened, openApp } from "./app.ts";
import { type Notes, readNotes } from "./notes.ts";
import { renderPage } from "./page.ts";
import { readPictures } from "./pictures.ts";
import { readPull, type TryPull } from "./pull.ts";

const USAGE = `Usage: node engine/src/try/cli.ts --pr <n> [--page-only] [--notes <file.json>] [--debug-port <port>]`;

export interface TryDeps {
  gh: Gh;
  repo: () => Promise<string>;
  env: NodeJS.ProcessEnv;
  say: (line: string) => void;
  /** Shows a page to the user. */
  show: (file: string) => Promise<void>;
  /** Where git fetches the pull request from; GitHub when not given. */
  url?: string;
  /** What opens the app, when it isn't `test-support/practice.ts`. */
  practice?: string;
}

/** The user's browser, unless this launch may not take their focus. */
async function show(file: string): Promise<void> {
  if (process.env.ISTACK_NO_FOCUS !== "1") await promisify(execFile)("open", [file]);
}

const realDeps = (): TryDeps => ({
  gh: runGh(),
  repo: () => readRepo(registryPath(import.meta.dirname)),
  env: process.env,
  say: (line) => console.log(line),
  show,
});

function options(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      pr: { type: "string" },
      "page-only": { type: "boolean" },
      notes: { type: "string" },
      "debug-port": { type: "string" },
    },
  });
  if (!/^[1-9]\d{0,8}$/.test(values.pr ?? "")) throw new Error(`Which pull request?\n${USAGE}`);
  const port = values["debug-port"];
  if (port !== undefined && !/^\d{4,5}$/.test(port)) {
    throw new Error(`--debug-port must be a port number\n${USAGE}`);
  }
  return { number: Number(values.pr), pageOnly: values["page-only"], notes: values.notes, port };
}

/** Writes the page about the pull request to a folder of its own, where it stays. */
async function makePage(gh: Gh, repo: string, pull: TryPull, notes: Notes): Promise<string> {
  const facts = await readFacts(gh, repo, pull.number);
  if (facts.head !== pull.head) {
    throw new Error("The pull request got a new commit just now. Run this again.");
  }
  const page = renderPage({
    ...{ pull, notes, body: facts.body, evidence: doneCheck(facts) },
    pictures: await readPictures(gh, facts, notes),
  });
  const file = join(await mkdtemp(join(tmpdir(), "istack-try-page-")), `pr-${pull.number}.html`);
  await writeFile(file, page);
  return file;
}

/** Opens the app, says why if it can't, with the last lines it printed. */
async function open(copy: Copy, dir: string, port: string | undefined, practice?: string) {
  const log = join(dir, "app.log");
  return openApp(copy, log, port, practice).catch(async (error: Error) => {
    const said = (await readFile(log, "utf8")).trim().split("\n").slice(-8).join("\n");
    throw new Error(`${error.message}\n${said}`);
  });
}

/** Runs the pull request's version until its window closes or this command is stopped. */
async function tryApp(
  deps: TryDeps,
  repo: string,
  pull: TryPull,
  page: string,
  port: string | undefined,
): Promise<void> {
  const { gh, env, say, url, practice } = deps;
  const stopping = new AbortController();
  const { signal } = stopping;
  const stop = () => stopping.abort(new Error("Stopped."));
  for (const name of ["SIGINT", "SIGTERM"] as const) process.on(name, stop);
  const dir = await mkdtemp(join(tmpdir(), "try-"));
  const copy = appCopy({ gh, repo, pull, url, env, dir, signal, say });
  try {
    const app: Opened = await open(await copy.make(), dir, port, practice);
    signal.addEventListener("abort", app.stop);
    if (signal.aborted) app.stop();
    await deps.show(page);
    say("The sample app is open. Close its window when you're done, and its copy is deleted.");
    await app.closed;
  } finally {
    await copy.clean();
    for (const name of ["SIGINT", "SIGTERM"] as const) process.off(name, stop);
  }
}

export async function main(argv: string[], deps: TryDeps = realDeps()): Promise<string> {
  const { number, pageOnly, notes: file, port } = options(argv);
  const { gh, say } = deps;
  const [repo, notes] = await Promise.all([deps.repo(), readNotes(file)]);
  const pull = await readPull(gh, repo, number);
  say(`Pull request #${number} of ${repo}, commit ${pull.head}`);
  const page = await makePage(gh, repo, pull, notes);
  say(`Page: ${page}`);
  if (pageOnly) {
    await deps.show(page);
    return "Made the page only. None of the pull request's code ran.";
  }
  say(
    "Heads up: this builds and runs code an agent wrote, on this Mac, as you. It gets sample data " +
      "and none of your logins, but it isn't locked away from your files.",
  );
  await tryApp(deps, repo, pull, page, port);
  return `Closed. The copy is deleted; the page stays at ${page}`;
}

if (import.meta.main) runCli(main);
