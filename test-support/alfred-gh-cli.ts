// GitHub as Alfred's tests have it (see alfred-world.ts), as a `gh` command: alfred-gh-cli.ts <dir>
// <gh's arguments>. Its issues and labels are in `github.json`, and `gh-calls.jsonl` lists every call.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface GhIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: "OPEN" | "CLOSED";
}

export interface GhWorld {
  issues: GhIssue[];
  labels: string[];
  private: boolean;
  /** The files on its default branch, for a look at one; none unless a test says. */
  files?: string[];
  /** The `issue create` that fails (1 is the next one), before or after GitHub has made the issue. */
  fail?: { create: number; after?: boolean };
  /** A command ("api", "issue create") that never ends. */
  hang?: string;
  /** A command GitHub can't be reached for. */
  refuse?: string;
  /** What the user adds to the first issue on GitHub just as each next one is made. */
  meanwhile?: string;
  /** What someone adds to an issue on GitHub right after it is edited. */
  added?: string;
}

const [dir = "", ...args] = process.argv.slice(2);
const file = join(dir, "github.json");
const github = JSON.parse(readFileSync(file, "utf8")) as GhWorld;
const save = () => writeFileSync(file, JSON.stringify(github));
const command = args[0] === "api" ? "api" : args.slice(0, 2).join(" ");
const values = (name: string) =>
  args.flatMap((arg, i) => (arg === name ? [args[i + 1] ?? ""] : []));
const body = () => readFileSync(values("--body-file")[0] ?? "", "utf8");
const repo = values("-R")[0] ?? process.env.GH_REPO;
appendFileSync(join(dir, "gh-calls.jsonl"), `${JSON.stringify({ args, repo })}\n`);

function stop(why: string): never {
  process.stderr.write(`${why}\n`);
  process.exit(1);
}

const shown = (one: GhIssue) => ({
  ...{ ...one, labels: one.labels.map((name) => ({ name })) },
  ...{ createdAt: "2026-12-22T12:00:00Z", author: { login: "owner" } },
});
const viewed = () =>
  github.issues.find(({ number }) => number === Number(args[2])) ??
  stop(`GraphQL: Could not resolve to an issue or pull request with the number of ${args[2]}.`);

function create(): string {
  const fail = github.fail;
  if (fail) fail.create -= 1;
  const failing = fail?.create === 0;
  if (failing && !fail?.after) {
    save();
    stop("HTTP 502: Bad Gateway (https://api.github.com/graphql)");
  }
  const number = Math.max(40, ...github.issues.map((one) => one.number)) + 1;
  const [title = ""] = values("--title");
  if (github.issues[0]) github.issues[0].body += github.meanwhile ?? "";
  github.issues.push({ number, title, body: body(), labels: values("--label"), state: "OPEN" });
  save();
  if (failing) stop("error connecting to api.github.com");
  return `https://github.com/${repo}/issues/${number}\n`;
}

function edit(): string {
  const issue = viewed();
  issue.title = values("--title")[0] ?? issue.title;
  if (values("--body-file").length) issue.body = body() + (github.added ?? "");
  const kept = issue.labels.filter((label) => !values("--remove-label").includes(label));
  issue.labels = [...new Set([...kept, ...values("--add-label")])];
  save();
  return "";
}

const COMMANDS: Record<string, () => string> = {
  api: () => {
    const path = /\/contents\/(.*)$/.exec(args[1] ?? "")?.[1];
    if (path === undefined)
      return JSON.stringify({ default_branch: "main", private: github.private });
    return github.files?.includes(decodeURIComponent(path)) ? "file\n" : stop("gh: HTTP 404");
  },
  "label list": () => `${github.labels.join("\n")}\n`,
  "issue create": create,
  "issue edit": edit,
  "issue view": () =>
    values("-q")[0] === ".body" ? `${viewed().body}\n` : JSON.stringify(shown(viewed())),
  "issue list": () => JSON.stringify([...github.issues].reverse().map(shown)),
};

if (github.hang && command.startsWith(github.hang)) {
  appendFileSync(join(dir, "pids.txt"), `${process.pid}\n`);
  // Until the test lets it go, or it is killed.
  const held = setInterval(() => {
    if (existsSync(join(dir, "go"))) finish(() => clearInterval(held));
  }, 20);
} else finish();

function finish(after = () => {}) {
  if (github.refuse === command || (github.refuse && args.join(" ").startsWith(github.refuse)))
    stop("error connecting to api.github.com");
  const answer = COMMANDS[command] ?? (() => stop(`unexpected gh call: ${args.join(" ")}`));
  process.stdout.write(answer());
  after();
}
