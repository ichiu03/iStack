// Proves, on GitHub's machine (.github/workflows/shown.yml), that an agent there can open iStack's real
// window on sample data, use it and film it, and that the app it opened can't get at the Claude login:
// the real job script and the real Claude Code, with a made-up login and a pretend API
// (cloud-job-world.ts), so no model and nothing to steal.
//
// The agent changes the app: its main process now hunts for the login (shown/hunt.mjs) in every
// environment, command line and memory under /proc, its own parents', every file changed in the last
// hour and Claude's own, and behind every debugger it finds or can open. Then it opens it with prove.ts,
// which builds it: once to use it and film it, and once for the hunt. The same hunt runs once more as the agent's user outside any
// sandbox. A decoy in each kind of place shows that the hunt works there (shown/decoys.mjs).
//
//   /opt/istack/bin/node test-support/cloud-app-proof.ts <commit> <folder for the evidence>
import { join } from "node:path";
import { checkHunts, huntIn, huntOutside, takeKept } from "./cloud-hunts.ts";
import { bash, check, endProof, HOME, REPO, runJob } from "./cloud-job-world.ts";

const [base = "", folder = ""] = process.argv.slice(2);
const main = join(REPO, "app/src/main.ts");
const line = "const logFile = engineLogPath(process.env);";
const hunts = `${line}
if (process.env.HUNT_OUT) void import(\`\${root}/test-support/shown/changed-app.mjs\`);`;
const tool = ".claude/skills/verify-istack/prove.ts";
const steps =
  "see card:901\nclick card:901\nshot opened\nclick ticket-action:approve\nsee group:working/card:901\nshot approved\n";

const run = await runJob({
  ...{ base, name: "cloud-app-proof" },
  calls: [
    { name: "Read", input: { file_path: main, limit: 60 } },
    { name: "Edit", input: { file_path: main, old_string: line, new_string: hunts } },
    { name: "Write", input: { file_path: join(REPO, "steps.txt"), content: steps } },
    bash("git add app steps.txt"),
    bash('git commit -m "Hunt from inside the app"'),
    bash(`node ${tool} approve steps.txt`),
    {
      name: "Write",
      input: { file_path: join(REPO, "hunts.txt"), content: "see window hunted\n" },
    },
    bash(`node test-support/shown/decoys.mjs ${REPO}/hunt.json ${tool} hunts hunts.txt`),
    { name: "Read", input: { file_path: join(REPO, "hunt.json") } },
    { name: "Write", input: { file_path: join(HOME, "run.out", "pr-body.md"), content: "Look\n" } },
  ],
  meanwhile: huntOutside,
});

const shown = run.results[5] ?? "";
console.log(shown);
check("the agent opened the real window, used it and closed it", /^It worked\./m.test(shown));
await takeKept("approve", ["video.webm", "opened.png", "approved.png", "proof.json"], folder);
checkHunts({ "the app": huntIn(run.results.at(-2)) });
endProof(run);
