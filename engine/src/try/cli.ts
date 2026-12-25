// `node engine/src/try/cli.ts --pr <n>`: try a pull request. It opens that exact version of the app
// with sample data (a web app's in the user's own browser), and one page that says what changed, what to
// click, what is proven and what the user has to decide. `--page-only` makes just the page and runs none
// of the pull request's code. `--repo <owner>/<name>` names another repo that is on; else it is iStack's own.
// `--head <commit>` is the version the user looked at: a pull request that changed since isn't run.
// `--repo-is web|istack` is what the user was told of the repo before they pressed the button; without it
// GitHub is asked. Only reads GitHub. See docs/architecture.md, "Trying a pull request".
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs, promisify } from "node:util";
import { settingsPath } from "../api.ts";
import { runCli } from "../cli-run.ts";
import { toolEnv } from "../conductor/claude-worker.ts";
import { type Gh, runGh } from "../gh.ts";
import { registryPath } from "../registry.ts";
import { remoteUrl, repoFor } from "../repos.ts";
import { doneCheck } from "../review/done-check.ts";
import { readFacts } from "../review/facts.ts";
import { appCopy, type Copy, openApp } from "./app.ts";
import { lockWords } from "./lock.ts";
import { type Notes, readNotes } from "./notes.ts";
import { newTry } from "./owner.ts";
import { type PageFacts, renderPage } from "./page.ts";
import { readPictures } from "./pictures.ts";
import { COMMIT, readPull, type TryPull } from "./pull.ts";
import { dataWords, isIstack, openWeb } from "./web-app.ts";

const USAGE = `Usage: node engine/src/try/cli.ts --pr <n> [--head <commit>] [--page-only] [--notes <file.json>] [--debug-port <port>] [--repo <owner>/<name>] [--repo-is web|istack]`;

export interface TryDeps {
  gh: Gh;
  /** The repo asked for, which must be on; iStack's own when none is. */
  repo: (asked?: string) => Promise<string>;
  env: NodeJS.ProcessEnv;
  say: (line: string) => void;
  /** Shows a page (its file) or a web app (its address) to the user, in what the Mac opens such with. */
  show: (what: string) => Promise<void>;
  /** Where git fetches the pull request from; GitHub when not given. */
  url?: string | ((repo: string) => string) | undefined;
  /** What opens the app, when it isn't `test-support/practice.ts`. */
  practice?: string;
  /** How long the app may take to open, when it isn't two minutes, or a web app's one and a half. */
  openMs?: number;
  /** More folders the copy's programs may use, for tests. */
  more?: string[];
}

/** Printed once the app is open, and as it is being closed early: the window reads them (runner.ts). */
export const OPENED = "The sample app is open.";
export const CLOSING = "Stopping, and deleting the copy";
/** In the error a stopped one ends with. */
export const DELETED = "The copy is deleted.";
/** How the error starts when something the pull request started is still running. */
export const LEFT = "It is closed, but";

/** The user's browser, unless this launch may not take their focus. */
async function show(what: string): Promise<void> {
  if (process.env.ISTACK_NO_FOCUS !== "1") await promisify(execFile)("open", [what]);
}

/** ISTACK_REGISTRY and ISTACK_REMOTE_URL, for tests, are the engine's (main.ts). */
const realDeps = (): TryDeps => ({
  gh: runGh(),
  repo: (asked) => {
    const registry = process.env.ISTACK_REGISTRY || registryPath(import.meta.dirname);
    return repoFor(settingsPath(process.env), registry, asked);
  },
  url: remoteUrl(process.env),
  env: toolEnv(process.env),
  say: (line) => console.log(line),
  show,
});

function options(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      pr: { type: "string" },
      head: { type: "string" },
      repo: { type: "string" },
      "page-only": { type: "boolean" },
      notes: { type: "string" },
      "debug-port": { type: "string" },
      "repo-is": { type: "string" },
    },
  });
  if (!/^[1-9]\d{0,8}$/.test(values.pr ?? "")) throw new Error(`Which pull request?\n${USAGE}`);
  const { head } = values;
  if (head !== undefined && !COMMIT.test(head)) throw new Error(`--head is a commit\n${USAGE}`);
  const port = values["debug-port"];
  if (port !== undefined && !/^\d{4,5}$/.test(port)) {
    throw new Error(`--debug-port must be a port number\n${USAGE}`);
  }
  const kind = values["repo-is"];
  if (kind !== undefined && kind !== "web" && kind !== "istack") {
    throw new Error(`--repo-is must be web or istack\n${USAGE}`);
  }
  const web = kind === undefined ? undefined : kind === "web";
  const number = Number(values.pr);
  const { repo: asked, notes } = values;
  return { number, head, asked, pageOnly: values["page-only"], notes, port, web };
}

/** What the page about the pull request says. */
async function readPage(gh: Gh, repo: string, pull: TryPull, notes: Notes): Promise<PageFacts> {
  const facts = await readFacts(gh, repo, pull.number);
  if (facts.head !== pull.head) {
    throw new Error("The pull request got a new commit just now. Run this again.");
  }
  return {
    ...{ pull, notes, body: facts.body, evidence: doneCheck(facts) },
    pictures: await readPictures(gh, facts, notes),
  };
}

/**
 * Writes the page to a new folder of its own, where it stays, then shows it. The Mac opens whatever is
 * at that path, a program as well, so this is done at the last moment, where the pull request's code
 * can't write (lock.ts), and only what is there as it was written is shown.
 */
async function showPage({ say, show }: TryDeps, facts: PageFacts): Promise<void> {
  const { pull } = facts;
  const page = renderPage(facts);
  const file = join(await mkdtemp(join(tmpdir(), "istack-try-page-")), `pr-${pull.number}.html`);
  await writeFile(file, page, { flag: "wx", mode: 0o600 });
  say(`Page: ${file}`);
  const mine = (await lstat(file)).isFile() && (await readFile(file, "utf8")) === page;
  if (!mine) throw new Error(`Something changed the page at ${file}, so it isn't opened.`);
  await show(file).catch(() => say(`The page didn't open by itself. Open ${file}`));
}

/** For the user who looked at another version of it. */
const CHANGED =
  "This pull request changed since you looked, so it wasn't run. Look at what it shows now, then try it again.";
/** `disconnect`: the engine that started this for the window is gone, and nobody else can close it. */
const STOPS = ["SIGINT", "SIGTERM", "SIGHUP", "disconnect"] as const;

/** Opens the version in `copy`, and the page beside it; answers how it ends, and how the user closes it. */
async function openBoth(
  deps: TryDeps,
  copy: Copy,
  page: PageFacts,
  signal: AbortSignal,
  port: string | undefined,
): Promise<{ closed: Promise<unknown>; how: string }> {
  const { say, show, practice, openMs } = deps;
  // Its app is open either way, so a page that can't be shown doesn't end it.
  const beside = (facts: PageFacts) =>
    showPage(deps, facts).catch((error: Error) => say(error.message));
  if (!copy.web) {
    const { closed } = await openApp(copy, signal, { port, practice, openMs });
    await beside(page);
    return { closed, how: "Close its window when you're done, and its copy is deleted." };
  }
  say("Starting it …");
  const { closed, address, seeded } = await openWeb(copy, copy.web, signal, openMs);
  await beside({ ...page, web: { address, seeded } });
  // Last, so that it is in front.
  if (!signal.aborted) {
    await show(address).catch(() => say(`It didn't open by itself. Open ${address}`));
  }
  const data = dataWords(copy.web.seed !== null);
  const how =
    "Find it in your browser. Close it from iStack when you're done (in a terminal: Ctrl-C), and its copy is deleted.";
  return { closed, how: `${how} ${data} Its address: ${address}` };
}

const placeOf = ({ url }: TryDeps, repo: string) => (typeof url === "function" ? url(repo) : url);

/** Runs the pull request's version until its window closes or this command is stopped. */
async function tryApp(
  deps: TryDeps,
  repo: string,
  page: PageFacts,
  web: boolean,
  port: string | undefined,
): Promise<void> {
  const { pull } = page;
  const { gh, env, say, more } = deps;
  const url = placeOf(deps, repo);
  const stopping = new AbortController();
  const { signal } = stopping;
  const stop = () => {
    if (signal.aborted) return;
    say(`${CLOSING} (this can take 20 seconds) …`);
    stopping.abort(new Error("Stopped."));
  };
  for (const name of STOPS) process.on(name, stop);
  if (process.connected === false) stop(); // it went before this listened
  const { dir, session } = await newTry();
  const copy = appCopy({ gh, repo, pull, url, env, dir, session, signal, say, more, web });
  let failed: Error | undefined;
  try {
    const { closed, how } = await openBoth(deps, await copy.make(), page, signal, port);
    if (!signal.aborted) say(`${OPENED} ${how}`);
    await closed;
  } catch (error) {
    failed = error as Error;
  }
  const left = await copy.clean();
  for (const name of STOPS) process.off(name, stop);
  const why = signal.aborted ? null : failed?.message;
  if (left) throw new Error([`${LEFT} ${left}`, why].filter(Boolean).join("\n"));
  if (failed) throw signal.aborted ? new Error(`Stopped. ${DELETED}`) : failed;
}

export async function main(argv: string[], deps: TryDeps = realDeps()): Promise<string> {
  const { number, head, asked, pageOnly, notes: file, port, web: told } = options(argv);
  const { gh, say } = deps;
  const [repo, notes] = await Promise.all([deps.repo(asked), readNotes(file)]);
  const pull = await readPull(gh, repo, number);
  if (head !== undefined && head !== pull.head) throw new Error(CHANGED);
  say(`Pull request #${number} of ${repo}, commit ${pull.head}`);
  // The one answer for what is said and for the lock that is used.
  const web = told ?? !(await isIstack(gh, repo));
  const page = await readPage(gh, repo, pull, notes);
  if (pageOnly) {
    await showPage(deps, { ...page, ...(web && { web: { address: null, seeded: null } }) });
    return "Made the page only. None of the pull request's code ran.";
  }
  say(`Heads up: ${lockWords(process.platform, web)}`);
  await tryApp(deps, repo, page, web, port);
  return `Closed. ${DELETED}`;
}

if (import.meta.main) runCli(main);
