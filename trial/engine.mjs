// A trial: what the engine makes of a run on GitHub that is then killed by force.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fetchResult, readSent, runState } from "../engine/src/conductor/cloud-run.ts";
import { its } from "./key.mjs";
const repo = process.env.GITHUB_REPOSITORY;
const gh = async (args) => (await promisify(execFile)("gh", args, { maxBuffer: 1 << 28 })).stdout;
const say = (...what) => console.log(new Date().toISOString(), ...what);
const show = (g) => JSON.stringify(g && { save: g.save, tip: g.tip.slice(0, 8), rest: g.rest?.slice(0, 8), restProblem: g.restProblem, steady: g.steady, finished: g.finished, last: g.conversation.match(/at 2026[^"]*/g)?.at(-1) });
let id;
while (!id) {
  const { workflow_runs } = JSON.parse(await gh(["api", `repos/${repo}/actions/runs?head_sha=${process.env.GITHUB_SHA}&per_page=50`]));
  id = workflow_runs.find((run) => run.path === ".github/workflows/cloud-run.yml")?.id;
  await new Promise((done) => setTimeout(done, 3000));
}
const run = { id, ...its };
const sent = { read: new Set() };
let last = 0;
for (const until = Date.now() + 18 * 60_000; Date.now() < until; ) {
  const { state, conclusion } = await runState(gh, repo, id);
  await readSent(gh, repo, run, 1, sent).catch((error) => say("couldn't read:", error.message));
  if (sent.problem) say("passed over:", sent.problem.message);
  sent.problem = undefined;
  if (sent.newest && sent.newest.save !== last) say(state, "newest", show(sent.newest));
  last = sent.newest?.save ?? 0;
  if (state === "done") {
    say("over:", conclusion, "and its result is", show(await fetchResult(gh, repo, run, { attempt: 1, save: last })));
    break;
  }
  await new Promise((done) => setTimeout(done, 5000));
}
