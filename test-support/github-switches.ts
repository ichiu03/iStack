// What a fake GitHub says of its checks: which it requires, which workflows are on, and what the last
// pull requests had reported. All on until a test switches one off.

const HOUR = 3_600_000;

interface PullRun {
  head_branch: string;
  head_sha: string;
  status: string;
  created_at: string;
  head_repository: { full_name: string };
}

export class Switches {
  /** Required by the branch's ruleset, and by the older branch protection. */
  required = ["check", "test-guard"];
  protection: string[] = [];
  workflows = [
    { name: "CI", path: ".github/workflows/ci.yml", state: "active" },
    { name: "Test-change guard", path: ".github/workflows/test-guard.yml", state: "active" },
    {
      ...{ name: "Test-change guard trigger", state: "active" },
      path: ".github/workflows/test-guard-trigger.yml",
    },
  ];
  /** The last pull requests' runs, the newest first, and what was reported on each commit. */
  runs: PullRun[] = [];
  reported: Record<string, string[]> = {};
  /** The paths asked for, about any of it. */
  asked: string[] = [];
  readonly #repo: string;

  constructor(repo: string) {
    this.#repo = repo;
  }

  /** A pull request pushed to `hours` before `now`, whose runs have ended with these checks reported. */
  ran(sha: string, checks: string[], hours = 2, now = new Date()): void {
    const created_at = new Date(now.getTime() - hours * HOUR).toISOString();
    const head_repository = { full_name: this.#repo };
    const about = { head_branch: `branch-${sha}`, head_sha: sha, status: "completed" };
    this.runs.push({ ...about, created_at, head_repository });
    this.reported[sha] = checks;
  }

  /** The answer to `gh api … repos/<repo>/<path>`; undefined for a path that isn't about checks. */
  answer(path: string): unknown {
    const contexts = (names: string[]) => names.map((context) => ({ context }));
    if (/^rules\/branches\/main\b/.test(path)) {
      const parameters = { required_status_checks: contexts(this.required) };
      return [[{ type: "deletion" }, { type: "required_status_checks", parameters }]];
    }
    if (path === "branches/main")
      return { protection: { required_status_checks: { contexts: this.protection } } };
    if (path.startsWith("actions/workflows?"))
      return { total_count: this.workflows.length, workflows: this.workflows };
    if (path.startsWith("actions/runs?event=pull_request")) {
      const until =
        new URLSearchParams(path.split("?")[1]).get("created")?.replace("<=", "") ?? "9";
      return { workflow_runs: this.runs.filter((run) => run.created_at <= until) };
    }
    const [, sha = "", list] = /^commits\/(\w+)\/(check-runs|status)/.exec(path) ?? [];
    const names = this.reported[sha];
    if (!names) return undefined;
    // As on GitHub, the guard reports a status and CI's jobs are check runs.
    const guard = names.filter((name) => name === "test-guard");
    if (list === "status") return { statuses: contexts(guard) };
    return { check_runs: names.filter((name) => name !== "test-guard").map((name) => ({ name })) };
  }
}
