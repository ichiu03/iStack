// Small pull requests handed in on GitHub's machines: they come back as from a run on this Mac, and the
// next run there starts from what landed.
import { execFileSync } from "node:child_process";
import { afterEach, describe, expect, it } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { type CloudWorld, cloudWorld } from "../../test-support/cloud-world.ts";
import { FAKE_REPO } from "../../test-support/github-fake.ts";
import { OWN, part, WHOLE } from "../../test-support/piece-world.ts";
import { afterPieces } from "../src/conductor/piece-next.ts";
import { routingInput } from "../src/conductor/route.ts";

let world: CloudWorld;
afterEach(() => world.close());

const DONE = JSON.stringify({ type: "result", subtype: "success", is_error: false });

/** Its first run hands in a part, and the next one the whole, on top of it. */
const PART_THEN_WHOLE = `case "$brief" in *"is in the ticket's branch"*) test -e part-1.md && :
${WHOLE};; *) :
${part(1)};; esac
echo '${DONE}'`;

/** Has a piece land as pieces.ts does: on GitHub, in the store, and the ticket let go on. */
async function land(): Promise<string> {
  const { runner, file, w } = world;
  const input = await routingInput(runner.deps.registryFile, file("settings"), runner.agents);
  const tip = world.read((s) => s.piecesOf({ ...KEY, attempt: 1 }))[0]?.tip as string;
  const mirror = `${file("mirrors")}/${FAKE_REPO}.git`;
  execFileSync("git", ["-C", mirror, "push", "-q", w.origin, `${tip}:refs/heads/${OWN}`]);
  world.read((s) => {
    const own = s.ticketBranch(KEY);
    if (!own) throw new Error("no branch of its own");
    const over = { state: "landed" as const, answered_at: world.clock.now.toISOString() };
    s.changePiece({ ...KEY, attempt: 1, n: 1 }, over);
    s.changeBranch(own, { landed: tip, on_github: true });
    const ticket = s.routedTicket(KEY.repo, KEY.number);
    if (ticket) afterPieces(s, ticket, { most: 2, input, now: world.clock.now });
  });
  return tip;
}

describe("in the cloud", { timeout: 60_000 }, () => {
  it("a small pull request comes back, and the next run there goes on from where it landed", async () => {
    world = await cloudWorld({ script: PART_THEN_WHOLE });
    await world.approve();
    await world.go();
    expect(world.place()).toMatchObject({ state: "finished" });
    expect(world.attempts()).toMatchObject([{ outcome: "waiting", pr: null }]);
    expect(world.read((s) => s.piecesOf({ ...KEY, attempt: 1 }))).toMatchObject([
      { n: 1, state: "handed", title: "Title 1", body: "Body 1", checks: ["Part 1 works"] },
    ]);
    const landed = await land();
    await world.go(2);
    expect(world.attempts()).toMatchObject([{ outcome: "waiting" }, { outcome: "waiting" }]);
    const own = world.read((s) => s.ticketBranch(KEY));
    expect(own).toMatchObject({ landed, attempt: 2, title: "The whole" });
    const mirror = `${world.file("mirrors")}/${FAKE_REPO}.git`;
    const parent = execFileSync("git", ["-C", mirror, "rev-parse", `${own?.tip}^`]).toString();
    expect(parent.trim()).toBe(landed);
  });

  it.each(["moved", "deleted"])(
    "a run's work isn't lost when someone %s the ticket's branch while no engine was there to take it",
    async (how) => {
      world = await cloudWorld({ script: PART_THEN_WHOLE });
      await world.approve();
      await world.go();
      const landed = await land();
      expect(world.engineThat("killed", "before", "/zip")).toBe("SIGKILL");
      const github = (...args: string[]) =>
        execFileSync("git", ["-C", world.w.origin, ...args])
          .toString()
          .trim();
      // As GitHub keeps what was in the small pull request that landed.
      world.read((s) => s.changePiece({ ...KEY, attempt: 1, n: 1 }, { pr: 201 }));
      github("update-ref", "refs/pull/201/head", landed);
      const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
      const theirs = github(
        ...who,
        "commit-tree",
        `${landed}^{tree}`,
        "-p",
        "main",
        "-m",
        "Theirs",
      );
      github(
        "update-ref",
        ...(how === "moved" ? [] : ["-d"]),
        `refs/heads/${OWN}`,
        ...(how === "moved" ? [theirs] : []),
      );
      await world.recover();
      expect(world.attempts()[1]).toMatchObject({ outcome: "waiting" });
      const log = await world.log(2);
      expect(log).not.toContain("an older copy was at its path");
      const own = world.read((s) => s.ticketBranch(KEY));
      expect(own).toMatchObject({ landed, attempt: 2, title: "The whole" });
      const mirror = `${world.file("mirrors")}/${FAKE_REPO}.git`;
      const subjects = ["-C", mirror, "log", "--format=%s", `${landed}..${own?.tip}`];
      expect(execFileSync("git", subjects).toString().trim()).toBe("The rest");
      expect(github("for-each-ref", "--format=%(objectname)", `refs/heads/${OWN}`)).toBe(
        how === "moved" ? theirs : "",
      );
    },
  );
});
