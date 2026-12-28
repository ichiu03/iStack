// A ticket, #7, whose agent hands in small pull requests: the real Claude Code adapter with real git, a
// `claude` on PATH that does what each run's shell script says, the watch that starts what is due, the watch
// that opens, checks and lands pieces, and PieceGithub. Nothing polls by itself, and nothing here touches
// ~/.istack. `killed` runs those watches in another process, for one that dies on the way.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BoardTicket } from "../engine/src/api.ts";
import { sendBack, stopTicket, unapprove } from "../engine/src/conductor/approval.ts";
import { newKeys } from "../engine/src/conductor/cloud-seal.ts";
import { launch } from "../engine/src/conductor/launch.ts";
import type { PieceRow } from "../engine/src/conductor/piece-rows.ts";
import { Pieces } from "../engine/src/conductor/pieces.ts";
import { requeue, routeTickets, routingInput } from "../engine/src/conductor/route.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import { apart } from "../engine/src/private-names.ts";
import type { Reviewer, ReviewInput } from "../engine/src/review/port.ts";
import type { ReviewerOutput } from "../engine/src/review/result.ts";
import { KEY, storeAt } from "./cant-do-world.ts";
import { type CloudHub, cloudGithub, keyFile, sendsFile } from "./cloud-github.ts";
import { CLOUD_TIMING } from "./cloud-timing.ts";
import { FAKE_REPO } from "./github-fake.ts";
import { sqlOn } from "./one-owner-world.ts";
import { fakePackages } from "./packages-fake.ts";
import { PieceGithub } from "./piece-github.ts";
import { switchReviews } from "./review-world.ts";
import { REGISTRY, runWorld } from "./worker-fake.ts";

/** The big pull request's branch, the ticket's own. */
export const OWN = "istack/7/claude-code/1";
export const pieceOf = (run: number, n: number) => `istack/7/piece/${run}-${n}`;

/** Shell that commits a file for the piece `n`, and hands it in unless `asked` says otherwise. */
export function part(
  n: number,
  { subject = `Part ${n}`, file = `part-${n}.md`, text = "Done.", rights = [] as number[] } = {},
) {
  const says = rights.length ? `, "rights": ${JSON.stringify(rights)}` : "";
  const json = `{"commit": "%s", "title": "Title ${n}", "body": "Body ${n}", "checks": ["Part ${n} works"]${says}}`;
  return `mkdir -p "$box/pieces" "$(dirname '${file}')"
echo '${text}' >> '${file}'
git add . && git -c user.name=w -c user.email=w@example.com commit -qm '${subject}'
printf '${json}' "$(git rev-parse HEAD)" > "$box/pieces/${n}.json"
`;
}
/** Shell that has more commits, and asks for the big pull request. */
export const WHOLE = `echo 'The rest.' >> rest.md
git add . && git -c user.name=w -c user.email=w@example.com commit -qm 'The rest'
echo 'The whole' > "$box/pr-title.txt"
printf '## What and why\\nAll of it.\\n' > "$box/pr-body.md"
`;
/** Shell that says that the big pull request puts these parts right. */
export const wholeRights = (...parts: number[]) =>
  `printf '${JSON.stringify(parts)}' > "$box/pr-rights.json"\n`;
/** Shell that asks for the big pull request with nothing more. */
export const ALL_IN = `echo 'The whole' > "$box/pr-title.txt"
printf '## What and why\\nAll of it.\\n' > "$box/pr-body.md"
`;

type Verdict = ReviewerOutput["verdict"];
/** What a check answers, by the piece's title; a yes for any other. */
export type Answers = Record<string, Verdict | (() => Promise<Verdict>)>;

/** A reviewer that answers by the pull request's title, at $1 each. */
export function byTitle(answers: Answers, seen: ReviewInput[] = []): Reviewer {
  return {
    name: "claude",
    async review(input) {
      seen.push(input);
      const said = answers[input.pr.title] ?? "ship";
      const verdict = typeof said === "string" ? said : await said();
      const finding = {
        file: "part-1.md",
        line: 1,
        severity: "major" as const,
        title: "It is wrong",
      };
      const raw: ReviewerOutput = {
        verdict,
        findings:
          verdict === "fix" ? [{ ...finding, body: "Say it right.", category: "wrong" }] : [],
        criteria: (input.ticket?.criteria ?? []).map(({ id }) => ({
          ...{ id, status: verdict === "ship" ? "met" : "not-judged", proof: "CI", why: "seen" },
        })),
        summary: `The fake says ${verdict}.`,
      };
      return { raw, model: "fake-1", costUsd: 1 };
    },
  };
}

/** The engine's watches on the world in `dir`: a new engine each time. */
export function enginesOf(
  dir: string,
  env: NodeJS.ProcessEnv,
  github: PieceGithub,
  how: { reviewer: Reviewer; now: () => Date; minuteMs?: number; partsMs?: number | undefined },
) {
  const file = (name: string) => join(dir, name);
  const hub: CloudHub = { dir: file("hub"), origin: github.origin, agent: file("bin/claude") };
  const inCloud = existsSync(hub.dir);
  const gh = inCloud ? cloudGithub(hub, github.gh) : github.gh;
  const runner = new Runner({
    ...{ storeFile: file("conductor.db"), registryFile: file("agents.yaml"), gh, env },
    ...{ settingsFile: file("settings"), ledgerFile: file("ledger.jsonl"), sandbox: true },
    ...{ claudeProjects: join(dir, "claude", "projects"), prices: async () => ({}) as never },
    isolation: {
      ...{ mirrorsDir: file("mirrors"), workDir: file("work"), remote: () => github.origin },
      apart: apart(github.gh, async () => ({
        ...{ own: FAKE_REPO, others: github.others.map((repo) => ({ repo, on: true })) },
      })),
    },
    timing: {
      minuteMs: how.minuteMs ?? 60_000,
      tickMs: 20,
      graceMs: 300,
      fetchMs: 10_000,
      scanRetryMs: 1,
      ...(how.partsMs && { partsMs: how.partsMs }),
      ...(inCloud && { cloud: { ...CLOUD_TIMING, sentMs: 30 } }),
    },
    now: how.now,
  });
  const places = { workDir: file("work"), runsDir: file("runs") };
  const reviewers = [how.reviewer];
  return {
    runner,
    starts: new Starts({ runner, places, repo: FAKE_REPO }),
    pieces: new Pieces({ runner, repo: FAKE_REPO, reviewers }),
  };
}

export interface PieceOptions {
  answers?: Answers;
  /** The user's other repos, for `ranWorld`. */
  others?: string[];
  /** How long a minute of a run's quiet takes. */
  minuteMs?: number;
  /** How often a run that works has its hand-ins looked at; without it, about as rarely as for real. */
  partsMs?: number;
  /** The registry's text changed. */
  registry?: (text: string) => string;
  /** The ticket's text. */
  body?: string;
  /** Its machine has the pretend npm and pnpm (packages-fake.ts). */
  packages?: boolean;
  /** Its runs go to the pretend GitHub's machines (cloud-github.ts), which send what is saved this often. */
  cloud?: { every: number; soon: number };
}

/** Where that GitHub keeps its runs, with the cloud switched on in the settings. */
async function openHub(dir: string, sends: PieceOptions["cloud"]): Promise<void> {
  const hub = { dir: join(dir, "hub") } as CloudHub;
  await mkdir(hub.dir);
  const { publicKey, privateKey } = newKeys();
  await writeFile(keyFile(hub), privateKey);
  await writeFile(sendsFile(hub), JSON.stringify(sends));
  await writeFile(join(dir, "settings"), `cloud=on\ncloud_key=${publicKey}\n`);
}

/** The world, the ticket approved, each of whose runs does the next of `turns` in its clone. */
export async function pieceWorld(turns: string[], options: PieceOptions = {}) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  const registry = switchReviews(await readFile(REGISTRY, "utf8"), true);
  await writeFile(file("agents.yaml"), (options.registry ?? ((text) => text))(registry));
  if (options.packages) await fakePackages(w.bin);
  await mkdir(file("turns"));
  for (const [i, turn] of turns.entries()) await writeFile(file(`turns/${i + 1}`), turn);
  const claude = `#!/bin/sh
here='${w.dir}'
echo run >> "$here/turns/count"
n=$(($(wc -l < "$here/turns/count")))
cat > "$here/turns/brief-$n.md"
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
. "$here/turns/$n"
echo '{"type":"result","subtype":"success","is_error":false,"result":"done","permission_denials":[]}'
`;
  await writeFile(join(w.bin, "claude"), claude, { mode: 0o755 });
  // git for an engine that is killed right after the call that `kill-after` describes has done its work.
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  const dying = `#!/bin/sh
'${real}' "$@"
code=$?
if [ -s '${file("kill-after")}' ] && printf 'git %s' "$*" | grep -qE -- "$(cat '${file("kill-after")}')"; then
  kill -KILL $PPID
fi
exit $code
`;
  await mkdir(file("dying"));
  await writeFile(file("dying/git"), dying, { mode: 0o755 });
  const github = new PieceGithub(w.dir, w.origin, w.prsFile);
  if (options.cloud) await openHub(w.dir, options.cloud);
  if (options.body) github.issue = { ...github.issue, body: options.body };
  const clock = { now: new Date(2026, 11, 21, 12) };
  const seen: ReviewInput[] = [];
  const answers = options.answers ?? {};
  const { minuteMs = 60_000, partsMs } = options;
  const how = { reviewer: byTitle(answers, seen), now: () => clock.now, minuteMs, partsMs };
  const newEngine = () => enginesOf(w.dir, w.env, github, how);
  const engine = newEngine();
  const store = storeAt(file("conductor.db"));
  const { read, attempts } = store;
  const input = () => routingInput(file("agents.yaml"), file("settings"), engine.runner.agents);
  await store.syncTicket(await input(), github.gh, clock.now);
  store.sayYes(await input(), clock.now, true);
  const pass = (ms: number) => {
    clock.now = new Date(clock.now.getTime() + ms);
  };
  /** One look at what is due, each run it starts to its end. */
  const go = async ({ starts, runner } = engine) => {
    pass(60_000);
    await starts.poll();
    await starts.idle();
    await runner.idle();
  };
  /** Looks at the pieces, each check to its end. */
  const look = async (times = 1, { pieces } = engine) => {
    for (let i = 0; i < times; i++) {
      await pieces.poll();
      await pieces.idle();
    }
  };
  const state = () => read((s) => s.ticket(KEY.repo, KEY.number)?.state);
  return {
    /** Who checks the pieces, for a test to have it do something else. */
    reviewer: how.reviewer,
    ...{
      w,
      file,
      github,
      clock,
      seen,
      answers,
      engine,
      newEngine,
      read,
      attempts,
      go,
      look,
      pass,
      state,
    },
    /** The pieces of a run, "1 landed". */
    pieces: (run = 1): string[] =>
      read((s) => s.piecesOf({ ...KEY, attempt: run })).map(
        (one: PieceRow) => `${one.n} ${one.state}`,
      ),
    rows: (run = 1) => read((s) => s.piecesOf({ ...KEY, attempt: run })),
    /** Looks until every piece is answered and what that leads to is done, or nothing changes any more. */
    async settle() {
      const now = () => JSON.stringify([state(), read((s) => s.ticketPieces(KEY)), github.writes]);
      for (let was = ""; was !== now(); ) {
        was = now();
        await look();
      }
    },
    brief: (run: number) => readFileSync(file(`turns/brief-${run}.md`), "utf8"),
    /** The ticket as the window gets it. */
    shown: async (): Promise<BoardTicket> => store.ticketShown(await input(), clock.now),
    route: () => read((s) => s.routedTicket(KEY.repo, KEY.number)?.route?.reason),
    /** The user presses Run; answers why nothing started, or null. */
    async run(): Promise<string | null> {
      const { runner } = engine;
      const places = { workDir: file("work"), runsDir: file("runs") };
      const from = { ...runner.deps, runner, places };
      const said = store.using((s) => launch(s, KEY, from));
      return said.then(
        () => null,
        (error: Error) => error.message,
      );
    },
    /** The user takes their yes back, or presses Stop. */
    hold: () => read((s) => unapprove(s, KEY, clock.now)),
    stop: () => read((s) => stopTicket(s, KEY, clock.now)),
    sync: async () => store.syncTicket(await input(), github.gh, clock.now),
    async sayYes() {
      store.sayYes(await input(), clock.now, true);
    },
    /** The user sends the ticket back unless they have it already, sends it on again, and says yes to it. */
    async sendOn() {
      const routing = await input();
      read((s) => {
        if (s.ticket(KEY.repo, KEY.number)?.state !== "needs_user") sendBack(s, KEY, clock.now);
        requeue(s, KEY.repo, KEY.number, clock.now);
        routeTickets(s, KEY.repo, routing, clock.now);
      });
      store.sayYes(routing, clock.now, true);
    },
    /** Another ticket, as this one is, whose small pull request is open; GitHub can't be asked about it. */
    another(number: number) {
      const db = file("conductor.db");
      const open = `UPDATE pieces SET state = 'open', over = 0, pr = ${number} WHERE number = ${number} AND n = 1;`;
      sqlOn(db, `${asSeven(db, number)} ${open}`);
      const { before } = github;
      github.before = (args) => {
        before(args);
        if (args[1] === "view" && args[2] === String(number)) throw new Error("connection reset");
      };
    },
    subjects: (branch: string) =>
      github
        .git("log", "--topo-order", "--reverse", "--format=%s", branch, "^main")
        .split("\n")
        .filter(Boolean),
    /**
     * Has an engine in another process look on until all is over, killed right after it did what `pattern`
     * describes (a git or gh call, or "review"); answers whether it was. Without one, it goes to the end. With
     * `works` it starts the ticket's run first, and is its engine.
     */
    async other(pattern = "", works = false): Promise<boolean> {
      writeFileSync(file("kill-after"), pattern);
      const cli = join(import.meta.dirname, "piece-engine-cli.ts");
      const args = [cli, w.dir, w.origin, w.prsFile, clock.now.toISOString()];
      if (works) args.push("works");
      const child = spawn(process.execPath, args, {
        env: w.env,
        stdio: ["ignore", "ignore", "inherit"],
      });
      await new Promise((done) => child.once("exit", done));
      const killed = child.signalCode === "SIGKILL";
      await rm(file("kill-after"), { force: true });
      return killed;
    },
    exists: (name: string) => existsSync(file(name)),
    async close() {
      await engine.pieces.stop();
      await engine.runner.stopAll();
      await engine.runner.idle();
    },
  };
}

/** The tables that hold what a ticket waits with. */
const COPIED = ["tickets", "routes", "yeses", "bodies", "attempts", "pieces", "ticket_branches"];

/** SQL that adds a ticket `number` which is as #7 is. */
export function asSeven(db: string, number: number): string {
  const copied = COPIED.map((table) => {
    const columns = columnsOf(db, table).filter((name) => name !== "number");
    const values = columns.map((name) =>
      table === "ticket_branches" && name === "branch" ? `branch || ${number}` : name,
    );
    return `INSERT INTO ${table} (number, ${columns}) SELECT ${number}, ${values} FROM ${table} WHERE number = 7;`;
  });
  return `PRAGMA foreign_keys = OFF; ${copied.join(" ")}`;
}

function columnsOf(path: string, table: string): string[] {
  const db = new DatabaseSync(path);
  const columns = db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all();
  db.close();
  return columns.map(({ name }) => String(name));
}

export type PieceWorld = Awaited<ReturnType<typeof pieceWorld>>;

const ran: PieceWorld[] = [];

/** Has `closeWorlds` close it. */
export const untilClosed = (w: PieceWorld) => ran.push(w);

/** That world with its first run done, until `closeWorlds`. */
export async function ranWorld(turns: string[], options?: PieceOptions): Promise<PieceWorld> {
  const w = await pieceWorld(turns, options);
  w.github.others.push(...(options?.others ?? []));
  untilClosed(w);
  await w.go();
  return w;
}

export async function closeWorlds(): Promise<void> {
  await Promise.all(ran.splice(0).map((w) => w.close()));
}
