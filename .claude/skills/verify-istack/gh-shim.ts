// The practice GitHub's writes, as a `gh` command. The tests' fake (test-support/window-gh-cli.ts)
// only reads, so this makes and edits issues in the same file, and hands every other call to it.
// gh-shim.ts <world.json> <the reading gh> <owner/name> <gh's arguments>.
import { spawnSync } from "node:child_process";
import { readFileSync, renameSync, writeFileSync } from "node:fs";

interface Issue {
  number: number;
  title: string;
  labels: string[];
  state: string;
  createdAt: string;
  body?: string;
}

const LABELS = {
  status: ["triage"],
  type: ["feature", "bugfix", "refactor", "chore", "test", "docs", "research", "migration"],
  risk: ["low", "medium", "high"],
  complexity: ["low", "medium", "high"],
  size: ["S", "M", "L"],
};

const [file = "", reader = "", repo = "", ...args] = process.argv.slice(2);
const command = args.slice(0, 2).join(" ");
const all = (name: string) =>
  args.flatMap((arg, i) => (arg === name ? (args[i + 1] ?? "").split(",") : []));
const one = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const text = () => {
  const from = one("--body-file");
  return from === undefined ? one("--body") : readFileSync(from, "utf8");
};
const issues = JSON.parse(readFileSync(file, "utf8")) as Issue[];
const save = () => {
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(issues));
  renameSync(`${file}.${process.pid}`, file); // never half-written for a reader
};
const known = () => issues.find(({ number }) => number === Number(args[2]));

function create(): string {
  const number = Math.max(900, ...issues.map((issue) => issue.number)) + 1;
  const [title, body] = [one("--title") ?? "", text() ?? ""];
  const createdAt = new Date().toISOString();
  issues.push({ number, title, body, labels: all("--label"), state: "OPEN", createdAt });
  save();
  return `https://github.com/${repo}/issues/${number}\n`;
}

function edit(): string {
  const issue = known();
  if (!issue) throw new Error(`Could not resolve to an issue with the number of ${args[2]}.`);
  issue.title = one("--title") ?? issue.title;
  issue.body = text() ?? issue.body;
  const kept = issue.labels.filter((label) => !all("--remove-label").includes(label));
  issue.labels = [...new Set([...kept, ...all("--add-label")])];
  save();
  return "";
}

const labels = () =>
  Object.entries(LABELS).flatMap(([group, values]) => values.map((value) => `${group}:${value}`));

/** What is answered here; null for the reading fake to answer. */
function answer(): string | null {
  if (args[0] === "api" && args[1] === `repos/${repo}`) {
    return JSON.stringify({ default_branch: "main", private: false });
  }
  if (command === "label list") return `${labels().join("\n")}\n`;
  if (command === "issue create") return create();
  if (command === "issue edit") return edit();
  if (command === "issue view" && one("-q") === ".body") return `${known()?.body ?? ""}\n`;
  return null;
}

try {
  const here = answer();
  if (here !== null) process.stdout.write(here);
  else process.exitCode = spawnSync(reader, args, { stdio: "inherit" }).status ?? 1;
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
