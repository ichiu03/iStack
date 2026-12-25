// An engine of the cloud world in a process of its own (cloud-world.ts), which ends at the step the test
// says: killed outright, as by a crash or a power cut, or shut down as an app's update does.
// cloud-engine.ts <EngineIn, as JSON>.
import { Runner, type RunnerDeps } from "../engine/src/conductor/run.ts";
import { Starts } from "../engine/src/conductor/starts.ts";
import { loadPrices } from "../engine/src/ledger/prices.ts";
import { type CloudHub, cloudGithub } from "./cloud-github.ts";
import { FAKE_REPO, world } from "./github-fake.ts";
import { ReviewGithub, withPr } from "./review-world.ts";
import { fakeRunGh, type RunIssue } from "./worker-fake.ts";

export interface EngineIn {
  deps: Pick<
    RunnerDeps,
    | ("storeFile" | "registryFile" | "settingsFile" | "ledgerFile" | "claudeProjects")
    | ("env" | "sandbox" | "timing")
  >;
  mirrorsDir: string;
  places: { workDir: string; runsDir: string };
  hub: CloudHub;
  prsFile: string;
  pricesFile: string;
  issue: RunIssue;
  now: string;
  /** The ticket's PR clashes with what has merged since, and is to be settled. */
  clashes?: boolean;
  /** Ends before or after GitHub does the first call whose words hold this. */
  ends: { when: "before" | "after"; call: string; how: "killed" | "shut down" };
}

if (import.meta.main) {
  const given = JSON.parse(process.argv[2] ?? "") as EngineIn;
  const { deps, hub, ends } = given;
  const github = cloudGithub(
    hub,
    fakeRunGh(() => world(given.issue), given.prsFile),
  );
  let ended = false;
  const end = async (when: "before" | "after", args: string[]) => {
    if (ended || when !== ends.when || !args.join(" ").includes(ends.call)) return;
    ended = true;
    if (ends.how === "killed") process.kill(process.pid, "SIGKILL");
    void runner.shutdown(10_000).then(() => process.exit(0));
  };
  const pull = new ReviewGithub(hub.origin, given.prsFile);
  pull.pr.mergeable = "CONFLICTING";
  const answers = given.clashes ? withPr(github, pull) : github;
  const runner: Runner = new Runner({
    ...deps,
    prices: () => loadPrices(given.pricesFile),
    isolation: {
      ...{ mirrorsDir: given.mirrorsDir, workDir: given.places.workDir },
      remote: () => hub.origin,
    },
    gh: async (args, signal) => {
      await end("before", args);
      const said = await answers(args, signal);
      await end("after", args);
      return said;
    },
    now: () => new Date(given.now),
  });
  const starts = new Starts({ runner, places: given.places, repo: FAKE_REPO });
  await starts.poll();
  await starts.idle();
  await runner.idle();
}
