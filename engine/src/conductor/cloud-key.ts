// `pnpm cloud-key`: makes the key pair that what a cloud run is sent is sealed to (cloud-parcel.ts). The
// private half goes straight to GitHub, as the secret CLOUD_JOB_KEY of the environment `istack-agents`,
// and is neither printed nor written here; the public half goes in the settings. Run again, it replaces
// both. The user's to run, once that environment is there: it changes the repository's settings.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { settingsPath } from "../api.ts";
import { ghPath, runGh } from "../gh.ts";
import { readRepo, registryPath } from "../registry.ts";
import { writeCloudKey } from "../settings.ts";
import { newKeys } from "./cloud-seal.ts";

const ENVIRONMENT = "istack-agents";
const SECRET = "CLOUD_JOB_KEY";
const MAIN_ONLY = `Give the repository an environment named ${ENVIRONMENT} that only the branch main may use (Settings, Environments, Deployment branches: selected branches, main), then run this again.`;

/** Whether only runs on `main` can read the environment's secrets. */
async function isMainOnly(repo: string): Promise<boolean> {
  const at = `repos/${repo}/environments/${ENVIRONMENT}/deployment-branch-policies`;
  const answer = await runGh()(["api", at]).catch(() => "{}"); // no such environment, or no such limit
  const { branch_policies = [] } = JSON.parse(answer) as { branch_policies?: { name: string }[] };
  return branch_policies.length === 1 && branch_policies[0]?.name === "main";
}

/** Hands `value` to gh on its input, so it is in no command line. */
async function saveSecret(repo: string, value: string): Promise<void> {
  const env = { ...process.env, PATH: ghPath(process.env.PATH) };
  const args = ["secret", "set", SECRET, "--env", ENVIRONMENT, "--repo", repo];
  const setting = promisify(execFile)("gh", args, { env, timeout: 60_000 });
  setting.child.stdin?.end(value);
  await setting;
}

async function main(): Promise<string> {
  const file = process.env.ISTACK_REGISTRY || registryPath(import.meta.dirname);
  const repo = await readRepo(file);
  if (!(await isMainOnly(repo))) throw new Error(`Nothing was changed. ${MAIN_ONLY}`);
  const { publicKey, privateKey } = newKeys();
  await saveSecret(repo, privateKey).catch(() => {
    throw new Error("GitHub didn't take the secret, so nothing was changed here.");
  });
  const settings = settingsPath(process.env);
  await writeCloudKey(settings, publicKey).catch((error: Error) => {
    throw new Error(
      `GitHub has the new key already, but its other half couldn't be written in ${settings}: ${error.message}. Until it is, no ticket runs on GitHub's machines. Put that right, then run this again: it makes a new pair.`,
    );
  });
  return `Done. GitHub has the private half as ${SECRET} in ${ENVIRONMENT}; it was not shown or kept here. The public half is in your settings: ${publicKey}`;
}

await main().then(console.log, (error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
