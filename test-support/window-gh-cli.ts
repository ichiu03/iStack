// The fake GitHub of the window's e2e tests as a command (windowGhBin): issues and runs' PRs from
// worker-fake.ts, and what the done check and the merges read of one PR from pr-fake.ts. Each is read
// from its file on every call, so a test changes GitHub by rewriting that file.
// window-gh-cli.ts <world.json> <prs.json> <pr-world.json> <owner/name> <gh args>.
import { existsSync, readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type PrWorld, prFakeGh } from "./pr-fake.ts";
import { runPrView } from "./run-pr.ts";
import { answerGh } from "./worker-fake.ts";

/** The files the fake answers from. A run's PR can be viewed only once `<prs>.view` exists. */
export interface GithubFiles {
  issues: string;
  prs: string;
  proof: string;
}

/** Puts it as `gh` in `bin`, for an engine in another process. */
export async function windowGhBin(bin: string, files: GithubFiles, repo: string): Promise<void> {
  const parts = [
    process.execPath,
    import.meta.filename,
    files.issues,
    files.prs,
    files.proof,
    repo,
  ];
  const command = parts.map((part) => JSON.stringify(part)).join(" ");
  await writeFile(join(bin, "gh"), `#!/bin/sh\nexec ${command} "$@"\n`, { mode: 0o755 });
}

/** Whether GitHub has a commit: of the runs' work, not of the PR the done check reads. */
const IS_THERE = /\/commits\/[0-9a-f]{40}$/;

/** What is read of the PR a finished ticket shows: its proof, what to see of it, and whose it is. */
const PR_READS = [
  "closingIssuesReferences",
  "body,files",
  "headRefOid,state,isCrossRepository,author",
];

/** The done check's own reads and the merges': the rest of GitHub's API, and that PR. */
const isProof = (args: string[]) =>
  (args[0] === "api" && args[1] !== "user" && !IS_THERE.test(args[1] ?? "")) ||
  args[0] === "run" ||
  args.some((arg) => arg.includes("mergeStateStatus") || PR_READS.some((one) => arg.endsWith(one)));

async function answer(): Promise<string> {
  const [issues = "", prs = "", proof = "", repo = "", ...args] = process.argv.slice(2);
  if (args.includes(".default_branch")) return "main\n";
  const viewed = args.join(" ").startsWith("pr view") && existsSync(`${prs}.view`);
  if (viewed && !isProof(args)) return runPrView(prs, process.env.ISTACK_REMOTE_URL ?? "");
  if (!isProof(args)) return answerGh(issues, prs, repo, args);
  return prFakeGh(() => JSON.parse(readFileSync(proof, "utf8")) as PrWorld)(args);
}

if (import.meta.main) {
  try {
    process.stdout.write(await answer());
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
