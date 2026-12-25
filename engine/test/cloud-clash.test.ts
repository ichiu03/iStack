// A clash settled on GitHub's machine: the job begins the same merge the Mac would, hands back only what
// the run made, and what a try left of it unfinished is there for the next one.
import { afterEach, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { withPr } from "../../test-support/review-world.ts";
import { REGISTRY } from "../../test-support/worker-fake.ts";
import { clashResult, prClash } from "../src/conductor/clash-run.ts";
import { mirrorOf } from "../src/conductor/isolation.ts";
import { routingInput } from "../src/conductor/route.ts";
import { keepClash } from "../src/conductor/verdict.ts";

let world: CloudWorld;
afterEach(() => world?.close());

const FILE = "clash.md";
/** The first run makes the PR, the second settles the clash and ends there, the third hands it in. */
const SCRIPT = `
asks() { echo T > "$box/pr-title.txt"; echo B > "$box/pr-body.md"; }
settled() { grep -v '^[<|=>]\\{7\\}' ${FILE} > both && mv both ${FILE}; }
echo '{"type":"assistant","message":{"id":"m'$$'","content":[]}}'
if ! git rev-parse -q --verify MERGE_HEAD > /dev/null; then
  echo ours > ${FILE}; commit Ours; asks
elif ! git rev-parse -q --verify saved-work > /dev/null; then
  settled; echo half > notes.md
else
  git checkout -q saved-work -- ${FILE} notes.md && commit 'Settle it'; asks
fi
echo '{"type":"result","subtype":"success","is_error":false}'`;

/** Ticket 7's PR made in the cloud, and its clash with what merged since taken on; an engine for it. */
async function clashing(script: string) {
  world = await cloudWorld({ script });
  await world.approve();
  await world.go();
  expect(world.attempts()).toMatchObject([{ outcome: "pr", pr: 107 }]);
  const before = world.github.head;
  await world.merges(FILE, "Say it better (#55)");

  const { deps, agents } = world.runner;
  const mirror = mirrorOf(deps.isolation, KEY.repo);
  world.git("push", "-q", mirror, "+main:refs/heads/main");
  const newest = world.git("rev-parse", "main");
  const clash = await prClash(mirror, before, { branch: "main", commit: newest }, process.env);
  expect(clash.files).toEqual([{ file: FILE, by: ["PR #55"] }]);
  const now = world.clock.now;
  const review = {
    ...{ ...KEY, head: before, attempt: 1, pr: 107, base: "main", adapter: "clash" },
    ...{ owner_pid: 1, owner_started: "x", started_at: now.toISOString() },
  };
  const result = clashResult(before, clash);
  const end = { result, comment: "x", usd: 0, ended_at: now.toISOString() };
  const input = await routingInput(REGISTRY, world.file("settings"), agents);
  world.read((store) =>
    keepClash(store, review, end, { input, most: 2, tries: 2, held: null, now }),
  );
  world.github.pr.mergeable = "CONFLICTING";
  const engine = world.engine({ gh: withPr(deps.gh, world.github) });
  return { before, newest, mirror, engine };
}

/** The PR's head is the merge that settled the clash, on top of what was there. */
function settledOn(before: string, newest: string) {
  const { head } = world.github;
  const parents = world.github.git("rev-parse", `${head}^1`, `${head}^2`);
  expect(parents.split("\n")).toEqual([before, newest]);
  expect(world.github.git("show", `${head}:${FILE}`)).toBe("ours\nchanged");
}

it("is settled in the same PR, going on with what a try left of it", async () => {
  const { before, newest, mirror, engine } = await clashing(SCRIPT);
  await world.go(1, engine);
  const second = world.attempts()[1];
  expect(second).toMatchObject({ outcome: "failed", fix_pr: 107 });
  const saved = `refs/istack/saved/${KEY.number}-2`;
  const git = (...args: string[]) => world.git("-C", mirror, ...args);
  expect(git("rev-parse", `${saved}^1`, `${saved}^2`).split("\n")).toEqual([before, newest]);
  await world.go(1, engine);
  expect(world.attempts()[2]).toMatchObject({ outcome: "pr", fix_pr: 107, pr: 107 });
  expect(world.runs()).toHaveLength(3); // none on the Mac
  settledOn(before, newest);
  expect(world.github.git("show", `${world.github.head}:notes.md`)).toBe("half");
}, 60_000);

it("keeps nothing of a try that left the merge as the job began it", async () => {
  const idle = SCRIPT.replace("settled; echo half > notes.md", ":");
  const { mirror, engine } = await clashing(idle);
  await world.go(1, engine);
  expect(world.attempts()[1]).toMatchObject({ outcome: "failed", fix_pr: 107 });
  expect(world.git("-C", mirror, "for-each-ref", "refs/istack/saved")).toBe("");
}, 60_000);

it.each([
  ["while the run goes", "after", "actions/runs/"],
  ["once its result is fetched", "after", "/zip"],
] as const)(
  "is handed in by the next engine when its own went %s",
  async (_name, when, call) => {
    const handsIn = SCRIPT.replace("echo half > notes.md", "commit 'Settle it'; asks");
    const { before, newest, engine } = await clashing(handsIn);
    expect(world.engineThat("killed", when, call, { clashes: true })).toBe("SIGKILL");
    expect(world.attempts()[1]).toMatchObject({ ended_at: null, fix_pr: 107 });
    expect(await world.recover(engine)).toBe(1);
    expect(world.attempts()[1]).toMatchObject({ outcome: "pr", fix_pr: 107, pr: 107 });
    expect(world.runs()).toHaveLength(2);
    settledOn(before, newest);
  },
  60_000,
);
