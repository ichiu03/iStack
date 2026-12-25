// An approved ticket's run on GitHub's machines (cloud-adapter.ts), end to end: the real engine and the
// real job, on a pretend GitHub (test-support/cloud-github.ts), with a pretend Claude.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import type { HubRun } from "../../test-support/cloud-github.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { MARKER } from "../../test-support/fake-resuming-claude.ts";
import { takeNewer } from "../../test-support/pstack-world.ts";
import { runDecisions } from "../src/conductor/decision-log.ts";
import { readVendored } from "../src/conductor/playbooks.ts";

/** The minutes a job is told it has, when a test makes them others than the engine's. */
const told = vi.hoisted(() => ({ minutes: "" }));
vi.mock("../src/conductor/cloud-parcel.ts", async (real) => {
  const parcels = await real<typeof import("../src/conductor/cloud-parcel.ts")>();
  const pack: typeof parcels.pack = (parcel, key) => {
    const { request } = parcel;
    const minutes = told.minutes || request.minutes;
    return parcels.pack({ ...parcel, request: { ...request, ...(minutes && { minutes }) } }, key);
  };
  return { ...parcels, pack };
});

const SLOW = 60_000;
let world: CloudWorld;
afterEach(async () => {
  told.minutes = "";
  await world.close();
});

const result = JSON.stringify({ type: "result", subtype: "success", is_error: false });
const DONE = `echo '${result}'`;
const ASKS = `echo 'Its title' > "$box/pr-title.txt"; echo 'Its body' > "$box/pr-body.md"`;
/** A token's shape, from parts, so no scanner takes this file for a leak. */
const SECRET = `gh${"p"}_${"a1B2c3D4e5".repeat(4)}`;

const branches = ({ w }: CloudWorld) =>
  execFileSync("git", ["-C", w.origin, "for-each-ref", "--format=%(refname:short)"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n");
const atOrigin = ({ w }: CloudWorld, path: string) =>
  execFileSync("git", ["-C", w.origin, "show", path], { encoding: "utf8" });

/** The files of the first try's saved work; null when none is saved. */
function savedFiles(one: CloudWorld): string[] | null {
  const git = ["-C", one.file(`mirrors/${KEY.repo}.git`)];
  const ref = "refs/istack/saved/7-1";
  try {
    const tree = ["ls-tree", "-r", "--name-only", ref];
    const files = execFileSync("git", [...git, ...tree], { encoding: "utf8", stdio: "pipe" });
    return files.trim().split("\n");
  } catch {
    return null;
  }
}

describe("a ticket's run in the cloud", () => {
  it(
    "works by the pstack iStack ships, which GitHub's machine has, also when runs here work by a newer one",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      await takeNewer(world.file("conductor.db"), "Only on this Mac.");
      await world.approve();
      await world.go();
      const [call] = await world.calls();
      expect(call?.brief).toMatch(/^You work in pstack's poteto mode\./);
      expect(call?.brief).not.toContain("Only on this Mac.");
      const { version, commit } = await readVendored();
      expect(await world.log(1)).toContain(`works by pstack ${version} (${commit.slice(0, 8)})`);
    },
    SLOW,
  );

  it(
    "ends in a PR the engine opens, with nothing of the ticket readable in public",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      world.github.issue.body = "TICKET-WORDS: the page is missing.";
      await world.sync();
      await world.approve();
      await world.go();
      const [attempt] = world.attempts();
      expect(attempt).toMatchObject({ outcome: "pr", pr: 107, reason: null });
      expect(world.state()).toBe("in_review");
      expect(branches(world)).toEqual(["istack/7/claude-code/1", "main"]);
      expect(atOrigin(world, "istack/7/claude-code/1:page-1.md")).toBe("The page.\n");
      const head = execFileSync("git", [
        "-C",
        world.w.origin,
        "rev-parse",
        "istack/7/claude-code/1",
      ]);
      const isOwn = world.read((store) => store.isOwnCommit(KEY, head.toString().trim()));
      expect(isOwn).toBe(true); // noted as it was pushed, not read off the pull request
      const [run, ...more] = world.runs();
      expect(more).toEqual([]);
      const [call] = await world.calls();
      expect(call?.brief).toContain("TICKET-WORDS");
      // There too pstack is loaded, and its helpers run on the ticket's own model and effort.
      expect(call?.brief).toMatch(/^You work in pstack's poteto mode\./);
      const given = (flag: string) => call?.args[call.args.indexOf(flag) + 1] ?? "";
      expect(given("--plugin-dir")).toMatch(/\/run\.playbooks$/);
      expect(JSON.parse(given("--settings")).env).toEqual({
        CLAUDE_CODE_SUBAGENT_MODEL: given("--model"),
        CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
        CLAUDE_CODE_EFFORT_LEVEL: given("--effort"),
      });
      expect(call?.brief).toContain("The run is stopped at 180 min or $37.50");
      expect(Object.keys(run?.inputs ?? {})).toEqual([
        ...["request_id", "public_key", "parcel", "parcel_key"],
      ]);
      expect(world.asked(run as HubRun).request).toMatchObject({ usd: "37.50", minutes: "180" });
      for (const hidden of [
        "TICKET-WORDS",
        "istack/7",
        "Its page",
        "claude-opus",
        "37.50",
        MARKER,
      ]) {
        expect(world.public()).not.toContain(hidden);
      }
      expect(await world.log(1)).toContain("working, call 1");
      expect(world.kept()).toEqual([]);
    },
    SLOW,
  );

  it(
    "never lets a planted secret reach GitHub, committed or not, in public or in a branch",
    async () => {
      const leaks = `echo ${SECRET} > notes.md; commit 'Add notes'; echo ${SECRET} > more.md`;
      world = await cloudWorld({ script: `${leaks}\n${ASKS}\n${DONE}` });
      await world.approve();
      await world.go();
      const [attempt] = world.attempts();
      expect(world.runs()).toHaveLength(1); // it ran there
      expect(attempt).toMatchObject({ outcome: "failed", pr: null });
      expect(attempt?.reason).toContain("its commits hold what looks like a secret");
      expect(branches(world)).toEqual(["main"]);
      expect(world.public()).not.toContain(SECRET);
      expect(savedFiles(world)).toBeNull(); // nor is it kept for the next try
    },
    SLOW,
  );

  it(
    "hands on what the agent said, and the work it left, committed or not, as a run on the Mac does",
    async () => {
      const work = "echo half > committed.txt; commit 'Half'; echo rest > uncommitted.txt";
      const said = `echo 'The page is not there.' > "$box/ticket-problem.md"
printf '## A typo\\nIn the title.\\n' > "$box/drafts.md"`;
      world = await cloudWorld({ script: `${work}\n${said}\n${DONE}` });
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([
        { outcome: "ticket_problem", reason: "The page is not there.", pr: null },
      ]);
      expect(world.runs()).toHaveLength(1); // it ran there
      expect(world.state()).toBe("needs_user");
      expect(savedFiles(world)).toEqual([
        ...["AGENTS.md", "committed.txt", "package.json", "uncommitted.txt"],
      ]);
      expect(world.read((store) => store.spotted(KEY.repo))).toMatchObject([{ title: "A typo" }]);
      expect(branches(world)).toEqual(["main"]);
    },
    SLOW,
  );

  it(
    "brings its decision log back, with the files of its clone there named as in the repo",
    async () => {
      const row =
        "2026-12-24T08:00:00Z\\tplan\\tKeep it short\\tIt reads well\\t/home/agent/repo/page.md\\tok";
      const logs = `printf 'ts\\tphase\\tdecision\\twhy\\tevidence\\tresult\\n${row}\\n' > "$box/decisions.tsv"`;
      const asks = `echo 'Its title' > "$box/pr-title.txt"
echo 'See /home/agent/repo/page.md and [mine](/home/agent/notes.md)' > "$box/pr-body.md"`;
      const work = "echo page > page.md; commit 'Page'";
      world = await cloudWorld({ script: `${work}\n${logs}\n${asks}\n${DONE}` });
      await world.approve();
      await world.go();
      expect(world.runs()).toHaveLength(1);
      const [attempt] = world.attempts();
      expect(attempt).toMatchObject({ outcome: "pr" });
      const [kept] = world.read((store) => runDecisions(store, KEY.repo, KEY.number));
      expect(kept).toMatchObject({
        rows: [{ decision: "Keep it short", evidence: "page.md", result: "ok" }],
        note: null,
      });
      const log = attempt?.log ?? "";
      expect(readFileSync(log.replace(/\.log$/, ".pr-body.md"), "utf8")).toContain(
        "See page.md and mine",
      );
      const brief = readFileSync(log.replace(/\.log$/, ".brief.md"), "utf8");
      expect(brief).toMatch(/The log is `\/home\/agent\/[^`]*decisions\.tsv`/);
    },
    SLOW,
  );

  it(
    "isn't failed by a decision log that can't be taken, and says that there is none",
    async () => {
      const work = "echo page > page.md; commit 'Page'";
      const huge = `head -c 200000 /dev/zero | tr '\\0' x > "$box/decisions.tsv"`;
      world = await cloudWorld({ script: `${work}\n${huge}\n${ASKS}\n${DONE}` });
      await world.approve();
      await world.go();
      expect(world.runs()).toHaveLength(1);
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      const [kept] = world.read((store) => runDecisions(store, KEY.repo, KEY.number));
      expect(kept).toMatchObject({ rows: [], note: "The one it left can't be read." });
    },
    SLOW,
  );

  it(
    "gives the next try the work saved, wherever that ran, and the playbooks to read",
    async () => {
      const first = "echo half > half.txt; commit 'Half'";
      const next = `git show saved-work:half.txt > got.txt
cp "$box/../run.playbooks/skills/figure-it-out/SKILL.md" playbook.md; commit 'Whole'`;
      const script = `if git rev-parse -q --verify saved-work; then ${next}\n${ASKS}\nelse ${first}; fi\n${DONE}`;
      world = await cloudWorld({ script });
      await world.approve();
      await world.go(2);
      expect(world.attempts().map(({ outcome }) => outcome)).toEqual(["failed", "pr"]);
      expect(atOrigin(world, "istack/7/claude-code/2:got.txt")).toBe("half\n");
      expect(atOrigin(world, "istack/7/claude-code/2:playbook.md")).toContain("figure");
    },
    SLOW,
  );

  it(
    "goes on with the ticket's conversation, sent and kept where nobody else can read it",
    async () => {
      world = await cloudWorld({ plan: ["nothing", "pr"] });
      await world.approve();
      await world.go(2);
      expect(world.attempts().map(({ outcome }) => outcome)).toEqual(["failed", "pr"]);
      const [first, second] = await world.calls();
      expect(first?.before).toBe("");
      expect(second?.before).toContain(MARKER);
      expect(second?.brief).not.toContain("## AGENTS.md"); // told only what is new
      expect(world.read((s) => s.resumed({ ...KEY, attempt: 2 }))).toBe(true);
      expect(world.conversations()).toHaveLength(1);
      const [again] = world.runs();
      const parcel = readFileSync(join(world.hub.dir, "blobs", again?.inputs.parcel ?? ""));
      expect(parcel.toString("latin1")).not.toContain(MARKER);
      expect(world.public()).not.toContain(MARKER);
      expect(await world.log(2)).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "starts afresh there with the whole brief when Claude Code can't go on, quoting nothing",
    async () => {
      world = await cloudWorld({ plan: ["nothing", "refuses", "pr"] });
      await world.approve();
      await world.go(2);
      expect(world.attempts().map(({ outcome }) => outcome)).toEqual(["failed", "pr"]);
      const [, , third] = await world.calls();
      expect(third?.before).toBe("");
      expect(third?.brief).toContain("## AGENTS.md");
      expect(world.read((s) => s.resumed({ ...KEY, attempt: 2 }))).toBe(false);
      expect(await world.log(2)).toContain("started over there, with the whole brief");
      expect(await world.log(2)).not.toContain(MARKER);
    },
    SLOW,
  );

  it(
    "takes a brief of any length, in the parcel",
    async () => {
      world = await cloudWorld({ plan: ["pr"] });
      world.github.issue.body = `TICKET-WORDS ${"x".repeat(66_000)}`;
      await world.sync();
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([{ outcome: "pr" }]);
      expect((await world.calls())[0]?.brief).toContain("TICKET-WORDS xxx");
      expect(JSON.stringify(world.runs()[0]?.inputs)).not.toContain("TICKET-WORDS");
    },
    SLOW,
  );

  it(
    "is given a last look after two failed tries, which leaves nothing but its words",
    async () => {
      world = await cloudWorld({ plan: ["nothing", "nothing", "looks"] });
      await world.approve();
      await world.go(3);
      expect(world.attempts().map(({ outcome }) => outcome)).toEqual([
        "failed",
        "failed",
        "looked",
      ]);
      expect(world.attempts()[2]?.reason).toContain("Both took the page for generated");
      expect(world.asked(world.runs()[0] as HubRun).request.look).toBe("yes");
      expect(branches(world)).toEqual(["main"]);
      expect(world.state()).toBe("needs_user");
    },
    SLOW,
  );

  it(
    "is stopped by the job itself at its time limit, this Mac asleep or not",
    async () => {
      world = await cloudWorld({ plan: ["hangs"] });
      told.minutes = "0.045"; // the job is told 2.7 seconds
      await world.approve();
      await world.go();
      expect(world.attempts()).toMatchObject([
        { outcome: "killed", reason: "past its time budget, 180 min", usd: 37.5 },
      ]);
    },
    SLOW,
  );
});
