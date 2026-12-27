// GitHub in the tests of a ticket's small pull requests: its branches are a real bare repo's, and its pull
// requests are in a file, so that an engine in another process sees the same after it was killed. As on
// GitHub, one whose base has all its commits counts as merged. Any gh call it doesn't know throws.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Gh } from "../engine/src/gh.ts";
import { FAKE_REPO, issue, world } from "./github-fake.ts";
import { TICKET_BODY } from "./review-world.ts";
import { DOCS_TICKET, FAKE_LOGIN, fakeRunGh, type RunIssue } from "./worker-fake.ts";

type Ci = "green" | "red" | "pending" | "missing" | "cancelled" | "unstarted";

export interface FakePr {
  number: number;
  head: string;
  base: string;
  title: string;
  body: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  /** Its last commit, also once its branch is gone. */
  sha: string;
  by: string;
}

interface State {
  prs: FakePr[];
  /** By the commit's subject: a fresh one per test needs no sha. */
  ci: Record<string, Ci>;
}

const DONE = {
  ...{ green: "success", red: "failure", cancelled: "cancelled" },
  ...{ pending: null, missing: null, unstarted: "failure" },
};

export class PieceGithub {
  readonly origin: string;
  readonly #file: string;
  /** Every call that changes something. */
  readonly writes: string[] = [];
  /** The user's other repos, which GitHub shows nobody. */
  readonly others: string[] = [];
  /** What it answers of a pull request's reviews; nothing asks for them unless the user named a reviewer. */
  outside: (() => unknown) | null = null;
  /** Runs before a call is answered, and after: a test's hand in it. */
  before: (args: string[]) => void = () => {};
  after: (args: string[]) => void = () => {};
  /** The ticket's issue. */
  issue: RunIssue = { ...issue(7, DOCS_TICKET), body: TICKET_BODY };
  readonly #issues: Gh;

  constructor(dir: string, origin: string, prsFile: string) {
    this.origin = origin;
    this.#file = `${dir}/github.json`;
    if (!existsSync(this.#file)) this.#save({ prs: [], ci: {} });
    this.#issues = fakeRunGh(() => world(this.issue), prsFile);
  }

  git(...args: string[]): string {
    return execFileSync("git", ["-C", this.origin, ...args], { encoding: "utf8" }).trim();
  }

  /** A branch's commit, "" for none. */
  at = (branch: string) =>
    this.git("for-each-ref", "--format=%(objectname)", `refs/heads/${branch}`);

  #load = () => JSON.parse(readFileSync(this.#file, "utf8")) as State;
  #save = (state: State) => writeFileSync(this.#file, JSON.stringify(state));

  /** Its pull requests as they are now, oldest first. */
  get prs(): FakePr[] {
    const state = this.#load();
    for (const pr of state.prs) {
      const now = this.at(pr.head);
      if (now && pr.state === "OPEN") pr.sha = now;
      this.git("update-ref", `refs/pull/${pr.number}/head`, pr.sha);
      if (pr.state === "OPEN" && this.#has(pr.base, pr.sha)) pr.state = "MERGED";
    }
    this.#save(state);
    return state.prs;
  }

  #has(branch: string, sha: string): boolean {
    try {
      this.git("merge-base", "--is-ancestor", sha, `refs/heads/${branch}`);
      return true;
    } catch {
      return false;
    }
  }

  #pr(number: number | string): FakePr {
    const pr = this.prs.find((one) => one.number === Number(number));
    if (!pr) throw new Error(`gh: no pull request ${number}`);
    return pr;
  }

  /** Changes a pull request, as someone does on GitHub. */
  change(number: number, to: Partial<FakePr>): void {
    const { prs, ci } = this.#load();
    this.#save({ ci, prs: prs.map((one) => (one.number === number ? { ...one, ...to } : one)) });
  }

  /** CI's result for the commit with this subject; green for any other. */
  ci(subject: string, result: Ci): void {
    const state = this.#load();
    this.#save({ ...state, ci: { ...state.ci, [subject]: result } });
  }

  /** Someone else's commit on a branch. */
  push(branch: string, subject = "Someone else's"): string {
    const [tree, on] = [this.git("rev-parse", `${branch}^{tree}`), this.at(branch)];
    const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
    const made = this.git(...who, "commit-tree", tree, "-p", on, "-m", subject);
    this.git("update-ref", `refs/heads/${branch}`, made);
    return made;
  }

  readonly gh: Gh = async (args) => {
    this.before(args);
    const said = await this.#answer(args);
    this.after(args);
    return said;
  };

  async #answer(args: string[]): Promise<string> {
    if (args[0] === "api" && args[1] !== "user")
      return this.#api(args.at(args[1] === "--paginate" ? 3 : 1) as string);
    const what = args.slice(0, 2).join(" ");
    const known = this.#commands[what];
    if (known && args.slice(-2).join(" ") !== `-R ${FAKE_REPO}`) {
      throw new Error(`gh call on no repo: ${args.join(" ")}`);
    }
    return known ? known(args) : this.#issues(args);
  }

  readonly #commands: Partial<Record<string, (args: string[]) => string>> = {
    "pr list": (args) => {
      const [head, base] = [after(args, "--head"), after(args, "--base")];
      const all = after(args, "--state") === "all";
      const found = this.prs.filter(
        (pr) => pr.head === head && (!base || pr.base === base) && (all || pr.state === "OPEN"),
      );
      return JSON.stringify(found.map((pr) => this.#listed(pr)));
    },
    "pr create": (args) => {
      const [head, base] = [after(args, "--head"), after(args, "--base") || "main"];
      const prs = this.prs;
      if (prs.some((pr) => pr.head === head && pr.base === base && pr.state === "OPEN")) {
        throw new Error(`a pull request for branch "${head}" already exists`);
      }
      const sha = this.at(head);
      if (!sha || !this.at(base)) throw new Error(`Head sha can't be blank (${head}, ${base})`);
      const number = 201 + prs.length;
      const words = {
        title: after(args, "--title"),
        body: readFileSync(after(args, "--body-file"), "utf8"),
      };
      const made: FakePr = { number, head, base, ...words, state: "OPEN", sha, by: FAKE_LOGIN };
      this.#save({ ...this.#load(), prs: [...prs, made] });
      this.writes.push(`opens ${head} into ${base}`);
      return `https://github.com/${FAKE_REPO}/pull/${number}\n`;
    },
    "pr view": (args) => {
      const pr = this.#pr(args[2] as string);
      return args.includes("--jq") ? pr.body : JSON.stringify(this.#listed(pr));
    },
    "pr diff": (args) => {
      const { base, sha } = this.#pr(args[2] as string);
      return this.git("diff", `${base}...${sha}`);
    },
    "pr edit": (args) => {
      const body = readFileSync(after(args, "--body-file"), "utf8");
      this.change(this.#pr(args[2] as string).number, { title: after(args, "--title"), body });
      return "";
    },
    "pr close": (args) => {
      this.change(this.#pr(args[2] as string).number, { state: "CLOSED" });
      this.writes.push(`closes #${args[2]}`);
      return "";
    },
    "issue edit": (args) => {
      this.writes.push(`labels ${args.slice(2, 5).join(" ")}`);
      return "";
    },
    "run list": (args) => {
      const sha = after(args, "--commit");
      const ci = this.#ciOf(sha);
      const run = { databaseId: Number.parseInt(sha.slice(0, 8), 16), conclusion: DONE[ci] };
      const status = ci === "pending" ? "in_progress" : "completed";
      return JSON.stringify(ci === "missing" ? [] : [{ ...run, status, createdAt: "2026-12-18" }]);
    },
    "run view": (args) => {
      const pr = this.prs.find(
        (one) => Number.parseInt(one.sha.slice(0, 8), 16) === Number(args[2]),
      );
      const ci = this.#ciOf(pr?.sha ?? "");
      const conclusion = DONE[ci];
      const steps = ci === "unstarted" ? [] : [{ number: 1, name: "Run pnpm test", conclusion }];
      return JSON.stringify({ jobs: [{ databaseId: 31, name: "check", conclusion, steps }] });
    },
  };

  #ciOf(sha: string): Ci {
    const subject = this.git("log", "-1", "--format=%s", sha);
    return this.#load().ci[subject] ?? "green";
  }

  #listed({ number, head, base, title, body, state, sha, by }: FakePr) {
    return {
      ...{ number, title, body, state, headRefName: head, baseRefName: base, headRefOid: sha },
      ...{ author: { login: by }, isCrossRepository: false, mergeable: "MERGEABLE", labels: [] },
      baseRefOid: this.at(base),
      closingIssuesReferences: [],
      url: `https://github.com/${FAKE_REPO}/pull/${number}`,
    };
  }

  /** The files a pull request adds: none of a run here changes one that was there. */
  #files({ base, sha }: FakePr) {
    const names = this.git("diff", "--name-only", `${base}...${sha}`).split("\n").filter(Boolean);
    return names.map((filename) => ({
      filename,
      status: "added",
      additions: 1,
      deletions: 0,
      changes: 1,
    }));
  }

  /** What a merge is weighed by: a commit, its files and CI's runs, of which it shows none. */
  #code(path: string): object | null {
    if (/\/actions\/runs\?head_sha=/.test(path)) return { workflow_runs: [] };
    if (/\/git\/trees\/\w+\?/.test(path)) return { tree: [], truncated: false };
    const [, of] = /\/commits\/(\w+)$/.exec(path) ?? [];
    return of ? { sha: this.git("rev-parse", of) } : null;
  }

  #api(path: string): string {
    if (path === "graphql" && this.outside) return JSON.stringify(this.outside());
    if (path === `repos/${FAKE_REPO}`) return "main\n";
    const code = this.#code(path);
    if (code) return JSON.stringify(code);
    const [, pr] = /\/pulls\/(\d+)\/files\?/.exec(path) ?? [];
    if (pr) return JSON.stringify([this.#files(this.#pr(pr))]);
    if (/\/comments\?/.test(path)) return "[[]]"; // nobody has written anything on them
    if (/\/commits\/\w+\/status$/.test(path)) return JSON.stringify({ statuses: [] });
    throw new Error(`unexpected gh call: api ${path}`);
  }
}

const after = (args: string[], name: string): string =>
  args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : "";
