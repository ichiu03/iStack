// Entry point for `.github/workflows/test-guard.yml`: `node ci/run-test-guard.ts`, configured by the
// environment the workflow sets (see `ci/github.ts`); RUN_ID is the trigger run being judged.
import { join } from "node:path";
import { githubClient, gitIn, isOwnRepo, readConfig } from "./github.ts";
import { runGuard } from "./test-guard.ts";

const config = readConfig(process.env);
const git = gitIn(process.cwd(), config);
const isOwn = isOwnRepo(config.site.repo, join(import.meta.dirname, ".."));
// This guard run's own log, where the full verdict is; the status links to it.
const ownRun = process.env.GITHUB_RUN_ID ?? "";
const runUrl = /^\d+$/.test(ownRun)
  ? `${config.site.server}/${config.site.repo}/actions/runs/${ownRun}`
  : undefined;
const github = githubClient(config.api, config.token);
console.log(await runGuard(github, config.site, config.runId, git, runUrl, isOwn));
