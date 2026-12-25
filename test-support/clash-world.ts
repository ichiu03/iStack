// Several tickets on one GitHub, to the merge: the real Claude Code adapter with real git, the watches that
// start, review and merge over a clock the test moves, and a GitHub that says which PRs clash as the real
// one does: by trying to merge them. `claude` is a shell script the test writes, one act per ticket and
// attempt. Nothing polls by itself, and nothing here touches ~/.istack or ~/.claude.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { approve, waitingOn } from "../engine/src/conductor/approval.ts";
import { readBoard } from "../engine/src/conductor/board.ts";
import { catchUp } from "../engine/src/conductor/catch-up.ts";
import { Merges } from "../engine/src/conductor/merges.ts";
import { Reviews } from "../engine/src/conductor/reviews.ts";
import { routeTickets, routingInput } from "../engine/src/conductor/route.ts";
import { Runner } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import { syncTickets } from "../engine/src/conductor/sync.ts";
import type { Gh } from "../engine/src/gh.ts";
import { ASKS, COMMITS, ends, storeAt } from "./cant-do-world.ts";
import { FAKE_REPO, world } from "./github-fake.ts";
import { Switches } from "./github-switches.ts";
import { safely } from "./proven-change.ts";
import {
  PR_BODY,
  ReviewGithub,
  scripted,
  switchReviews,
  TICKET,
  TICKET_BODY,
} from "./review-world.ts";
import { fakeRunGh, REGISTRY, runWorld } from "./worker-fake.ts";

/** The file the tickets clash on, as it is before any of them. */
export const SHARED = "shared.md";
const BEFORE = "one\ntwo\nthree\n";

/** Shell that hands in the run's work. */
const HANDS_IN = `${COMMITS}${ASKS}cp "$here/pr-body-$number.md" "$box/pr-body.md"\n${ends()}`;
/** Shell that changes the shared file's one line to the ticket's own, and hands that in. */
export const CHANGES = `sed -i.old "s/^two.*/two of $number/" ${SHARED} && rm -f ${SHARED}.old\n${HANDS_IN}`;
/** Shell that settles a clash on that line, and is cut off there: both sides' words, none of git's markers. */
export const HALF = `sed -i.old -e '/^|||||||/,/^=======/d' -e '/^<<<<<<</d' -e '/^>>>>>>>/d' ${SHARED} && rm -f ${SHARED}.old\n${ends()}`;
/** Shell that settles it and hands that in. */
export const SETTLES = HALF.replace(ends(), HANDS_IN);
/** Shell that goes on with what a cut-off try had settled. */
export const GOES_ON = `git checkout -q saved-work -- ${SHARED}\n${HANDS_IN}`;
/** Shell that hands a clash in as it found it. */
export const LEAVES_IT = HANDS_IN;

const ROOT = `repos/${FAKE_REPO}/`;

/** GitHub with a PR per ticket: which clash, and what a merge or an update of a branch makes of them. */
class ClashGithub {
  readonly prs: ReviewGithub[];
  readonly #issues: Gh;
  /** The commits CI could run on: those of a PR that didn't clash. */
  readonly #ran = new Set<string>();
  /** The PRs, by number, that it is still working out whether they clash. */
  readonly unsure = new Set<number>();
  /** Every call it got. */
  readonly calls: string[][] = [];
  /** Which of its checks are on. */
  readonly switches = new Switches(FAKE_REPO);

  constructor(origin: string, prsFile: string, tickets: number[]) {
    this.prs = tickets.map((ticket) => new ReviewGithub(origin, prsFile, ticket));
    this.#issues = fakeRunGh(() => world(...this.prs.map(({ issue }) => issue)), prsFile);
  }

  of(ticket: number): ReviewGithub {
    const found = this.prs.find(({ number }) => number === 100 + ticket);
    if (!found) throw new Error(`no ticket ${ticket}`);
    return found;
  }

  get #git() {
    return (...args: string[]) => (this.prs[0] as ReviewGithub).git(...args);
  }

  /**
   * The tree a merge of `head` into main makes, or null when they clash: whatever the repo's .gitattributes
   * say of how to merge a file, which is read from no commit here.
   */
  #merged(head: string): string | null {
    const none = `attr.tree=${this.#git("hash-object", "-t", "tree", "/dev/null")}`;
    try {
      return this.#git("-c", none, "merge-tree", "--write-tree", "main", head).split(
        "\n",
      )[0] as string;
    } catch {
      return null;
    }
  }

  /** A commit that merges main and a PR's `head`, its parents in the order given. */
  #commit(title: string, head: string, ...parents: string[]): string {
    const tree = this.#merged(head);
    if (!tree) throw new Error("GraphQL: Pull request has merge conflicts");
    const who = ["-c", "user.name=web-flow", "-c", "user.email=noreply@example.com"];
    const from = parents.flatMap((one) => ["-p", one]);
    return this.#git(...who, "commit-tree", tree, "-m", title, ...from);
  }

  /** Merges a ticket's PR as GitHub does, by the user or as it is asked to. */
  merge(ticket: number): void {
    const pr = this.of(ticket);
    const { head, branch } = pr;
    const title = `Merge pull request #${pr.number} from owner/${branch}`;
    this.#git("update-ref", "refs/heads/main", this.#commit(title, head, "main", head));
    this.#git("update-ref", "-d", `refs/heads/${branch}`);
    pr.pr.state = "MERGED";
  }

  /** What GitHub shows of a PR: whether it clashes, and CI only on a commit it could run on. */
  #look(pr: ReviewGithub): void {
    if (pr.pr.state !== "OPEN" || !this.#git("for-each-ref", `refs/heads/${pr.branch}`)) return;
    const clean = this.#merged(pr.head) !== null;
    if (clean) this.#ran.add(pr.head);
    pr.pr.mergeable = clean ? "MERGEABLE" : "CONFLICTING";
    if (this.unsure.has(pr.number)) pr.pr.mergeable = "UNKNOWN";
    if (!this.#ran.has(pr.head)) pr.ciOf.set(pr.head, "pending");
    else if (pr.ciOf.get(pr.head) === "pending") pr.ciOf.delete(pr.head);
  }

  /** The PR a call is about, by its number or a commit of its own; else the first. */
  #about(args: string[]): ReviewGithub {
    const said = args.join(" ");
    const named = this.prs.find(
      ({ number }) => args[2] === String(number) || said.includes(`s/${number}/`),
    );
    const head = /[0-9a-f]{40}/.exec(said)?.[0];
    const byHead = () =>
      this.prs.find((pr) => pr.pr.state !== "NONE" && this.#has(pr) && pr.head === head);
    const comment = /comments\/(\d+)\d{3}$/.exec(args[3] ?? "")?.[1];
    const byComment = this.prs.find(({ number }) => String(number) === comment);
    return named ?? byComment ?? byHead() ?? (this.prs[0] as ReviewGithub);
  }

  #has = (pr: ReviewGithub) => this.#git("for-each-ref", `refs/heads/${pr.branch}`) !== "";

  readonly gh: Gh = async (args) => {
    this.calls.push(args);
    const command = args.slice(0, 2).join(" ");
    const known = /^(issue \w+|pr (create|list|diff)|api user)$/.test(command);
    if (known) return this.#issues(args);
    const asked = args.find((arg) => arg.startsWith(ROOT))?.slice(ROOT.length) ?? "";
    const checks = args.includes("--method") ? undefined : this.switches.answer(asked);
    return checks === undefined ? this.#ofPr(command, args) : JSON.stringify(checks);
  };

  async #ofPr(command: string, args: string[]): Promise<string> {
    const pr = this.#about(args);
    if (command === "pr merge") {
      this.merge(pr.number - 100);
      return "";
    }
    if (args.some((arg) => arg.endsWith("/update-branch"))) {
      const made = this.#commit("Merge branch 'main'", pr.head, pr.head, "main");
      this.#git("update-ref", `refs/heads/${pr.branch}`, made);
      return "{}";
    }
    this.#look(pr);
    const said = await pr.gh(args);
    if (command !== "pr view" || args.includes("--jq")) return said;
    const mergeStateStatus = pr.pr.mergeable === "MERGEABLE" ? "CLEAN" : "DIRTY";
    const more = { isDraft: false, isCrossRepository: false, mergeStateStatus, mergedAt: null };
    return JSON.stringify({ ...JSON.parse(said), ...more, headRefName: pr.branch });
  }
}

/** What claude does, by ticket and attempt (`7/1`), in shell; CHANGES in a first one that isn't named. */
export type Acts = Record<string, string>;

/** `files` are on main before any ticket; `answers` are the first of its fresh agents', who pass all after. */
export async function clashWorld(
  acts: Acts,
  tickets = [TICKET, TICKET + 1],
  files: Record<string, string> = {},
  answers: unknown[] = [],
) {
  const w = await runWorld();
  const file = (name: string) => join(w.dir, name);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", w.checkout, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
      { encoding: "utf8" },
    ).trim();
  /** Commits a file to `branch` on GitHub, as someone with a clone. */
  const push = async (name: string, text: string, title: string, branch = "main") => {
    git("fetch", "-q", "origin", branch);
    git("switch", "-q", "--detach", "FETCH_HEAD");
    await mkdir(dirname(join(w.checkout, name)), { recursive: true });
    await writeFile(join(w.checkout, name), text);
    git("add", ".");
    git("commit", "-qm", title);
    git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  };
  await push(SHARED, BEFORE, "A page they share");
  for (const [name, text] of Object.entries(files)) await push(name, text, `Add ${name}`);

  const github = new ClashGithub(w.origin, w.prsFile, tickets);
  await mkdir(file("briefs"));
  for (const ticket of tickets) {
    github.of(ticket).issue.body = TICKET_BODY;
    const body = PR_BODY.replace(`#${TICKET}`, `#${ticket}`);
    github.of(ticket).pr.body = body;
    await writeFile(file(`pr-body-${ticket}.md`), body);
  }
  const act = Object.entries(acts).map(([at, text]) => `${at})\n${text};;`);
  const script = `#!/bin/sh
here='${w.dir}'
cat > "$here/brief-$$"
while [ $# -gt 0 ]; do [ "$1" = --add-dir ] && box=$2; shift; done
number=$(sed -n 's/^# Ticket #\\([0-9]*\\) .*/\\1/p' "$here/brief-$$" | head -1)
try=$(sed -n 's/.*attempt \\([0-9]*\\)[:.].*/\\1/p' "$here/brief-$$" | head -1)
mv "$here/brief-$$" "$here/briefs/$number-$try.md"
case "$number/$try" in
${act.join("\n")}
*/1)
${CHANGES};;
*)
${ends()};;
esac
`;
  await writeFile(join(w.bin, "claude"), script, { mode: 0o755 });

  const registryFile = file("agents.yaml");
  await writeFile(registryFile, switchReviews(await readFile(REGISTRY, "utf8"), true));
  await writeFile(file("settings"), "daily_limit=off\nauto_merge=on\n");
  const clock = { now: new Date(2026, 11, 21, 12) };
  const { gh } = github;
  const runner = new Runner({
    ...{ storeFile: file("conductor.db"), registryFile, settingsFile: file("settings"), gh },
    ...{ ledgerFile: file("ledger.jsonl"), claudeProjects: w.claudeProjects, env: w.env },
    ...{ prices: async () => ({}) as never, sandbox: true, now: () => clock.now },
    isolation: { mirrorsDir: file("mirrors"), workDir: file("work"), remote: () => w.origin },
    timing: { minuteMs: 60_000, tickMs: 20, graceMs: 300, fetchMs: 10_000, scanRetryMs: 1 },
  });
  const places = { workDir: file("work"), runsDir: file("runs") };
  const starts = new Starts({ runner, places, repo: FAKE_REPO });
  const always = scripted("claude", [...answers, ...Array(20).fill(safely())]);
  const reviews = new Reviews({ runner, repo: FAKE_REPO, reviewers: [always.reviewer] });
  const merges = new Merges({ runner, repo: FAKE_REPO });
  const { read, using } = storeAt(file("conductor.db"));
  const input = () => routingInput(registryFile, file("settings"), runner.agents);
  const key = (number: number) => ({ repo: FAKE_REPO, number });
  const routing = await input();
  await using((store) => syncTickets(store, gh, FAKE_REPO, clock.now));
  read((store) => routeTickets(store, FAKE_REPO, routing, clock.now));

  const yes = (number: number) =>
    read((store) => {
      const ticket = store.routedTicket(FAKE_REPO, number);
      if (!ticket) throw new Error(`no ticket ${number}`);
      const { version } = waitingOn(store, ticket, routing);
      approve(store, key(number), version, routing, clock.now, true);
    });

  /** The runs that may start now, to their end. */
  const run = async () => {
    await starts.poll();
    await starts.idle();
    await runner.idle();
  };
  const later = () => {
    clock.now = new Date(clock.now.getTime() + 11 * 60_000);
  };
  /** The review watch looks once, a while later, and what it starts ends. */
  const checks = async () => {
    later();
    await reviews.poll();
    await reviews.idle();
  };
  /** One look of each watch in turn, a while later, and all that starts to its end. */
  const look = async () => {
    later();
    await run();
    await reviews.poll();
    await reviews.idle();
    await merges.poll();
  };
  return {
    ...{ w, file, github, push, runner, starts, reviews, merges, read, clock, run, look, checks },
    seen: always.seen,
    /** The user's yes to each ticket, and its first run to its end: its PR is open. */
    async finish(...numbers: number[]) {
      for (const number of numbers) yes(number);
      clock.now = new Date(clock.now.getTime() + 60_000);
      await run();
    },
    async looks(times: number) {
      for (let i = 0; i < times; i++) await look();
    },
    state: (number: number) => read((store) => store.ticket(FAKE_REPO, number)?.state),
    /** A ticket's runs: how each ended, and the PR it was to fix. */
    runs: (number: number) =>
      read((store) => store.attempts(FAKE_REPO, number)).map(({ outcome, fix_pr }) => [
        outcome,
        fix_pr,
      ]),
    attempts: (number: number) => read((store) => store.attempts(FAKE_REPO, number)),
    tries: (number: number) => read((store) => store.failedTries(FAKE_REPO, number)),
    waits: (number: number) => read((store) => store.reviewWait(FAKE_REPO, number)),
    shown: async (number: number) => {
      const board = await using((store) =>
        readBoard(store, FAKE_REPO, routing, registryFile, clock.now),
      );
      return board.tickets.find((one) => one.number === number);
    },
    /** What a report made now says, GitHub asked again. */
    report: () =>
      catchUp(
        {
          ...{ repo: FAKE_REPO, storeFile: file("conductor.db"), registryFile, gh },
          ...{ settingsFile: file("settings"), now: () => clock.now },
        },
        "requested",
      ),
    brief: (number: number, attempt: number) => {
      const path = file(`briefs/${number}-${attempt}.md`);
      return existsSync(path) ? readFileSync(path, "utf8") : null;
    },
    /** The PRs whose branch GitHub was asked to bring up to date, in that order. */
    updates: () =>
      github.calls.flatMap(
        (args) => /\/pulls\/(\d+)\/update-branch/.exec(args.join(" "))?.slice(1).map(Number) ?? [],
      ),
    /** A file on main now. */
    onMain: (name: string) => github.of(tickets[0] as number).git("show", `main:${name}`),
    async close() {
      await reviews.stop();
      await merges.stop();
      await runner.stopAll();
      await runner.idle();
      await starts.stop();
    },
  };
}

export type ClashWorld = Awaited<ReturnType<typeof clashWorld>>;
