// What a fake GitHub says of its checks: which it requires, which workflows are on, and what the last
// pull requests had reported. All on until a test switches one off.

const HOUR = 3_600_000;
/** GitHub Actions, as an app. */
export const ACTIONS = 15368;

interface PullRun {
  head_branch: string;
  head_sha: string;
  status: string;
  created_at: string;
  head_repository: { full_name: string };
}

const contexts = (names: string[]) => names.map((context) => ({ context }));

export class Switches {
  /** Required by the branch's ruleset, and by the older branch protection. */
  required = ["check", "test-guard"];
  protection: string[] = [];
  /** Checks the ruleset requires of another app than GitHub Actions; null for anyone's word. */
  others: { context: string; app: number | null }[] = [];
  workflows = [
    { name: "CI", path: ".github/workflows/ci.yml", state: "active" },
    { name: "Test-change guard", path: ".github/workflows/test-guard.yml", state: "active" },
    {
      ...{ name: "Test-change guard trigger", state: "active" },
      path: ".github/workflows/test-guard-trigger.yml",
    },
    { name: "New tests", path: ".github/workflows/new-tests.yml", state: "active" },
  ];
  /** The last pull requests' runs, the newest first, and what was reported on each commit. */
  runs: PullRun[] = [];
  reported: Record<string, string[]> = {};
  /** The checks whose job was skipped, which GitHub reports too. */
  skipped: string[] = [];
  /** How many workflows GitHub says there are, when it lists fewer. */
  total: number | null = null;
  /** The paths asked for, about any of it. */
  asked: string[] = [];
  readonly #repo: string;
  readonly #now: () => Date;

  /** `now` is the clock of the world it is part of. */
  constructor(repo: string, now = () => new Date()) {
    this.#repo = repo;
    this.#now = now;
  }

  /** A pull request pushed to `hours` before `now`, whose runs have ended with these checks reported;
   * `more` says what is otherwise about them. */
  ran(sha: string, checks: string[], hours = 2, more: Partial<PullRun> = {}): void {
    const created_at = new Date(this.#now().getTime() - hours * HOUR).toISOString();
    const head_repository = { full_name: this.#repo };
    const about = { head_branch: `branch-${sha}`, head_sha: sha, status: "completed" };
    this.runs.push({ ...about, created_at, head_repository, ...more });
    this.reported[sha] = checks;
  }

  /** The two ways a branch requires its checks. */
  #rules(): unknown {
    const others = this.others.map(({ context, app }) => ({ context, integration_id: app }));
    const checks = [
      ...contexts(this.required).map((one) => ({ ...one, integration_id: ACTIONS })),
      ...others,
    ];
    const parameters = { required_status_checks: checks };
    return [[{ type: "deletion" }, { type: "required_status_checks", parameters }]];
  }

  #protection(): unknown {
    const checks = contexts(this.protection).map((one) => ({ ...one, app_id: ACTIONS }));
    return { protection: { required_status_checks: { contexts: this.protection, checks } } };
  }

  /** The answer to `gh api … repos/<repo>/<path>`; undefined for a path that isn't about checks. */
  answer(path: string): unknown {
    if (/^rules\/branches\/main\b/.test(path)) return this.#rules();
    if (path === "branches/main") return this.#protection();
    if (path.startsWith("actions/workflows?"))
      return { total_count: this.total ?? this.workflows.length, workflows: this.workflows };
    if (path.startsWith("actions/runs?event=pull_request")) {
      const [, how, at = "9"] =
        /^(<=|>)(.+)/.exec(new URLSearchParams(path.split("?")[1]).get("created") ?? "") ?? [];
      const isAsked = (run: PullRun) => (how === ">" ? run.created_at > at : run.created_at <= at);
      return { workflow_runs: this.runs.filter(isAsked) };
    }
    const [, sha = "", list] = /^commits\/(\w+)\/(check-runs|status)/.exec(path) ?? [];
    const names = this.reported[sha];
    if (!names) return undefined;
    // As on GitHub, the guard reports a status and CI's jobs are check runs.
    const guard = names.filter((name) => name === "test-guard");
    if (list === "status") return { statuses: contexts(guard) };
    const conclusion = (name: string) => (this.skipped.includes(name) ? "skipped" : "success");
    const jobs = names.filter((name) => name !== "test-guard");
    return { check_runs: jobs.map((name) => ({ name, conclusion: conclusion(name) })) };
  }
}
