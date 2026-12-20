// What Claude Code's Linux sandbox leaves in a clone's git folder (engine/src/bench/container.ts):
// only empty placeholders go, so harvest still refuses a file an attempt wrote there.
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { dropPlaceholders } from "../src/bench/container.ts";

describe("the placeholders a sandbox leaves in a clone", () => {
  it("go when empty, and stay when an attempt wrote in them or linked their folder", async () => {
    const dir = await mkdtemp(join(tmpdir(), "istack-placeholders-"));
    const git = join(dir, "clone", ".git");
    await mkdir(join(git, "objects", "info"), { recursive: true });
    for (const name of ["config.worktree", "objects/info/alternates"]) {
      await writeFile(join(git, name), "");
    }
    await writeFile(join(git, "commondir"), "/elsewhere\n");
    await dropPlaceholders(join(dir, "clone"));
    expect(existsSync(join(git, "config.worktree"))).toBe(false);
    expect(existsSync(join(git, "objects/info/alternates"))).toBe(false);
    expect(existsSync(join(git, "commondir"))).toBe(true);

    const outside = join(dir, "outside");
    await mkdir(join(outside, "info"), { recursive: true });
    await writeFile(join(outside, "info", "alternates"), "");
    await mkdir(join(dir, "linked", ".git"), { recursive: true });
    await symlink(outside, join(dir, "linked", ".git", "objects"));
    await dropPlaceholders(join(dir, "linked"));
    expect(existsSync(join(outside, "info", "alternates"))).toBe(true);
  });
});
