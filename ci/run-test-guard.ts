// Entry point for `.github/workflows/test-guard.yml`: `node ci/run-test-guard.ts`, configured by the
// environment the workflow sets (see `ci/github.ts`); RUN_ID is the trigger run being judged.
import { execFileSync } from "node:child_process";
import { githubClient, readConfig } from "./github.ts";
import { runGuard } from "./test-guard.ts";

const config = readConfig(process.env);
const git = (args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 30 });
// This guard run's own log, where the full verdict is; the status links to it.
const ownRun = process.env.GITHUB_RUN_ID ?? "";
const runUrl = /^\d+$/.test(ownRun)
  ? `${config.site.server}/${config.site.repo}/actions/runs/${ownRun}`
  : undefined;
const github = githubClient(config.api, config.token);
console.log(await runGuard(github, config.site, config.runId, git, runUrl));
