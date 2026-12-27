// A run whose helpers build side by side (copies.test.ts), by the real adapter and git with a pretend Claude: what is
// joined is its work like any other, here and on GitHub's machines, and what isn't when it is cut off is no work yet.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { KEY } from "../../test-support/cant-do-world.ts";
import { cloudWorld } from "../../test-support/cloud-world.ts";
import { copiesLeft } from "../../test-support/copies-world.ts";
import { killedWorld } from "../../test-support/killed-world.ts";
import { atWork, pause } from "../../test-support/piece-limit.ts";
import {
  closeWorlds,
  OWN,
  type PieceWorld,
  ranWorld,
  WHOLE,
} from "../../test-support/piece-world.ts";

const LONG = { timeout: 90_000 };
afterEach(closeWorlds);

/** Shell in which `copies` is the command, whose checks always pass, and git knows who commits. */
const LEAD = `box=\${box:-$(pwd | sed 's,\\(.*\\)/work/,\\1/runs/,').out}
mkdir -p "$box/bin" && printf '#!/bin/sh\\nexit 0\\n' > "$box/bin/pnpm" && chmod +x "$box/bin/pnpm"
export PATH="$box/bin:$PATH" GIT_AUTHOR_NAME=w GIT_AUTHOR_EMAIL=w@example.com GIT_COMMITTER_NAME=w GIT_COMMITTER_EMAIL=w@example.com
copies() { node "\${box%.out}.playbooks/copies/copies.ts" "$@"; }
joins() { copies join "$1" --message "Add $1" --check test; }
`;
/** Copies for two parts, each with its file written. */
const BUILT = `${LEAD}copies make api=api ui=ui
mkdir "$box/copies/api/api" "$box/copies/ui/ui"
echo done > "$box/copies/api/api/one.txt"; echo done > "$box/copies/ui/ui/one.txt"
`;
const left = (w: PieceWorld) => copiesLeft(String(w.attempts()[0]?.log));

describe("a run whose helpers built side by side", LONG, () => {
  it("hands in one line of commits, and leaves none of the copies on the disk", async () => {
    const w = await ranWorld([`${BUILT}joins ui; joins api\n${WHOLE}`]);
    await w.settle();
    expect(w.state()).toBe("in_review");
    expect(w.subjects(OWN)).toEqual(["Add ui", "Add api", "The rest"]);
    expect(w.github.git("show", `${OWN}:api/one.txt`)).toBe("done");
    expect(left(w)).toEqual([]);
  });

  it("is refused for a secret in what was joined, as for any other", async () => {
    const token = ["ghp", "a".repeat(36)].join("_");
    const w = await ranWorld([
      `${BUILT}echo '${token}' > "$box/copies/api/api/one.txt"\njoins api\n${WHOLE}`,
    ]);
    expect(w.attempts()[0]).toMatchObject({ outcome: "failed", pr: null });
    expect(w.attempts()[0]?.reason).toContain("looks like a secret");
    expect(w.github.git("branch", "--list", OWN)).toBe("");
  });

  it("goes on from what was joined when it is paused, and does the rest again", async () => {
    const next = `ls api ui > "$here/there" 2>/dev/null; git status --porcelain >> "$here/there"\n${BUILT}joins ui\n${WHOLE}`;
    const w = await atWork(`${BUILT}joins api\n`, [next]);
    const saved = await w.engine.runner.saveNow(KEY);
    const mirror = w.file(`mirrors/${KEY.repo}.git`);
    const names = ["ls-tree", "-r", "--name-only", String(saved?.saved)];
    const held = execFileSync("git", ["-C", mirror, ...names], { encoding: "utf8" });
    expect([held.includes("api/one.txt"), held.includes("ui/one.txt")]).toEqual([true, false]);
    await pause(w);
    expect(left(w)).toEqual([]);
    w.pass(12 * 60 * 60_000);
    await w.go();
    expect(readFileSync(w.file("there"), "utf8")).toBe("api:\none.txt\n");
    expect(w.brief(2)).toMatch(
      /helpers' copies too \(a part is joined only if `git log` shows it\)/,
    );
    await w.settle();
    expect(w.subjects(String(w.attempts().at(-1)?.branch))).toEqual([
      "Add api",
      "Add ui",
      "The rest",
    ]);
    expect(w.read((s) => s.failedTries(KEY.repo, KEY.number))).toBe(0);
  });

  it("whose engine dies leaves its next run what was joined, and no copy or helper at work", async () => {
    const helper = `(cd "$box/copies/ui" && exec sleep 987) &\n`;
    const x = await killedWorld(
      { does: `${BUILT}joins api\n${helper}`, act: "hangs" },
      { does: ":", act: "hangs" },
    );
    onTestFinished(() => x.close());
    const engine = await x.engine();
    const soon = { timeout: 40_000, interval: 50 };
    await expect.poll(() => x.works(1), soon).toBe(true);
    const copies = () => copiesLeft(String(x.attempts()[0]?.log));
    expect(copies()).toHaveLength(1);
    await x.kill(engine);
    await x.engine();
    await expect.poll(() => x.works(2), soon).toBe(true);
    const { files, status } = x.state(2);
    expect([
      Object.keys(files).includes("api/one.txt"),
      Object.keys(files).includes("ui/one.txt"),
    ]).toEqual([true, false]);
    expect(status).toBe("");
    expect(copies()).toEqual([]);
    const running = execFileSync("ps", ["-A", "-ww", "-o", "command="], { encoding: "utf8" });
    expect(running.split("\n").filter((line) => line === "sleep 987")).toEqual([]);
  });

  it("does the same on GitHub's machines", async () => {
    const asks = `echo 'The whole' > "$box/pr-title.txt"; echo 'All of it.' > "$box/pr-body.md"`;
    const world = await cloudWorld({ script: `${BUILT}joins api; joins ui\n${asks}` });
    onTestFinished(() => world.close());
    await world.sync();
    await world.approve();
    await world.go();
    const [run] = world.attempts();
    expect(run?.outcome).toBe("pr");
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", world.w.origin, ...args], { encoding: "utf8" });
    expect(git("log", "--format=%s", "-3", String(run?.branch))).toBe("Add ui\nAdd api\ninit\n");
  });
});
