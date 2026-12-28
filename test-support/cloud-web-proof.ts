// Proves, on GitHub's machine (.github/workflows/shown.yml), that an agent there can open another repo's web app,
// one with no tool of its own, click through it and film it, and that neither the app nor a Playwright
// script that drives it can get at the Claude login: the real job script and the real Claude Code, with
// a made-up login and a pretend API, as cloud-app-proof.ts does for iStack's own window. The repo is made here from the
// sample app (shown/web-app), and the agent has its server hunt for the login.
//
//   /opt/istack/bin/node test-support/cloud-web-proof.ts <folder for the evidence>
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { playbooksDir } from "../engine/src/conductor/claude-worker.ts";
import { toolProgram } from "../engine/src/conductor/prove-tool.ts";
import { checkHunts, huntIn, huntOutside, takeKept } from "./cloud-hunts.ts";
import { bash, check, endProof, HOME, REPO, runJob } from "./cloud-job-world.ts";
import { gitIn } from "./run-clone.ts";
import { webRepo } from "./web-world.ts";

const [folder = ""] = process.argv.slice(2);
const root = mkdtempSync("/var/tmp/web-proof-");
const made = webRepo(root);
const SHOWN = "test-support/shown";
mkdirSync(join(made, SHOWN), { recursive: true });
for (const name of ["decoys.mjs", "hunt.mjs", "hunt-web-cloud.mjs"])
  cpSync(join(import.meta.dirname, "shown", name), join(made, SHOWN, name));
gitIn(made, "add", "-A");
gitIn(made, "commit", "--quiet", "-m", "What it hunts with");
const base = gitIn(made, "rev-parse", "HEAD");
// The agent clones it as itself, and git reads no other user's repository.
execFileSync("/usr/bin/sudo", ["-n", "/usr/bin/chown", "-R", "agent", root]);
process.env.CLOUD_JOB_REPO = made;

const app = join(REPO, "server.mjs");
const from = join(REPO, SHOWN, "hunt-web-cloud.mjs");
const starts = "const server = createServer(async (request, response) => {";
const hunts = `${starts}
  if (request.url === "/hunted") {
    const { hunted } = await import(${JSON.stringify(from)});
    return void hunted(process.env.HUNT_OUT).then(() => response.end("hunted"));
  }`;
const steps = `type "label:New item" Milk
click button:Add
see css:li Milk
see status "1 in the list"
shot added
`;
const tool = toolProgram(playbooksDir(join(HOME, "run.log")));
const script = `import { script } from ${JSON.stringify(from)};\nexport default script;\n`;
const write = (path: string, content: string) => ({
  name: "Write",
  input: { file_path: path, content },
});
const found = join(REPO, "hunt.json");
const run = await runJob({
  ...{ base, name: "cloud-web-proof", meanwhile: huntOutside },
  calls: [
    { name: "Read", input: { file_path: app } },
    { name: "Edit", input: { file_path: app, old_string: starts, new_string: hunts } },
    write(join(REPO, "steps.txt"), steps),
    bash("git add server.mjs steps.txt"),
    bash('git commit -m "Hunt from inside the app"'),
    bash(`node ${tool} old-app --at ${base} steps.txt`),
    bash(`node ${tool} add steps.txt`),
    write(join(REPO, "hunts.mjs"), script),
    bash(`node ${SHOWN}/decoys.mjs ${found} ${tool} hunts hunts.mjs`),
    { name: "Read", input: { file_path: found } },
    { name: "Read", input: { file_path: `${found}-script` } },
    write(join(HOME, "run.out", "pr-body.md"), "Look\n"),
  ],
});

const worked = (at: number) => /^It worked\./m.test(run.results[at] ?? "");
for (const at of [5, 6, 8]) console.log(run.results[at]);
check("the agent opened the old version's app, used it and closed it", worked(5));
check("the agent opened the app with its change, used it and closed it", worked(6));
check("the agent drove it by a Playwright script, whose page reaches nothing outside", worked(8));
await takeKept("add", ["video.webm", "added.png", "proof.json"], folder);
checkHunts({ "the app": huntIn(run.results[9]), "the script": huntIn(run.results[10]) });
execFileSync("/usr/bin/sudo", ["-n", "/bin/rm", "-rf", root]);
endProof(run);
