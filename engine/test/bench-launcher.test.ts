// bench/container/run.sh against a fake `docker` that records its arguments: what it gives the
// container, and that the token never goes on a command line. What the container then is, is
// checked in it (bench-container.test.ts).
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const CONTAINER = join(import.meta.dirname, "..", "..", "bench", "container");
/** Records its arguments and token; run with a port last, as the check is, it asks that port too. */
const DOCKER = `#!/bin/sh
for last; do :; done
[ "$1" = run ] && echo "token:$CLAUDE_CODE_OAUTH_TOKEN" > "$FAKE_LOG.env"
case "$last" in *[!0-9]*) ;; *) curl -s "http://127.0.0.1:$last" > "$FAKE_LOG.served" ;; esac
for a in "$@"; do printf "%s\\n" "$a"; done > "$FAKE_LOG.$1"
`;

/** Runs the launcher from a checkout of its own; `git: "file"` makes that a worktree. */
function launch(
  args: string[],
  env: Record<string, string> = {},
  git: "folder" | "file" = "folder",
) {
  const dir = mkdtempSync(join(tmpdir(), "istack-launcher-"));
  const repo = join(dir, "repo");
  cpSync(CONTAINER, join(repo, "bench", "container"), { recursive: true });
  if (git === "folder") mkdirSync(join(repo, ".git"));
  else writeFileSync(join(repo, ".git"), "gitdir: /elsewhere\n");
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "docker"), DOCKER, { mode: 0o755 });
  symlinkSync(process.execPath, join(dir, "bin", "node"));
  const log = join(dir, "docker");
  const home = { HOME: dir, FAKE_LOG: log, PATH: `${join(dir, "bin")}:/usr/bin:/bin` };
  const ran = spawnSync(join(repo, "bench", "container", "run.sh"), args, {
    env: { ...home, ...env },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = (name: string) =>
    existsSync(`${log}.${name}`) ? readFileSync(`${log}.${name}`, "utf8").split("\n") : [];
  return { dir, repo, status: ran.status, out: ran.stdout + ran.stderr, lines };
}

describe("the container's launcher", () => {
  const TOKEN = "test-token-value";

  it("runs the benchmark with no privileges, two mounts and the token only by name", () => {
    const { dir, repo, status, out, lines } = launch(["run", "--cases", "port-flake-2"], {
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
    });
    expect(status, out).toBe(0);
    const args = lines("run");
    const valuesOf = (flag: string) => args.filter((_, i) => args[i - 1] === flag);
    expect(valuesOf("--cap-drop")).toEqual(["ALL"]);
    expect(valuesOf("--security-opt")).toContain("no-new-privileges");
    expect(valuesOf("--mount")).toEqual([
      `type=bind,source=${repo},target=/home/bench/iStack,readonly`,
      `type=bind,source=${join(dir, ".istack", "bench")},target=/home/bench/results`,
    ]);
    const all = args.join("\n");
    expect(all).not.toMatch(
      /--privileged|--cap-add|--volume|^-v$|docker\.sock|--network|--pid$|--user/m,
    );
    expect(valuesOf("--env")).toEqual(["CLAUDE_CODE_OAUTH_TOKEN"]);
    expect(lines("env")[0]).toBe(`token:${TOKEN}`);
    expect(`${all}${lines("build").join("\n")}${out}`).not.toContain(TOKEN);
    expect(args.slice(-9, -1)).toEqual([
      "istack-bench",
      "node",
      "/home/bench/iStack/engine/src/bench/cli.ts",
      "run",
      "--export",
      "/home/bench/results",
      "--cases",
      "port-flake-2",
    ]);
  });

  it("passes no token to anything but a run, and refuses a run without one", () => {
    const validate = launch(["validate"], { CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect(validate.status, validate.out).toBe(0);
    expect(validate.lines("run")).not.toContain("--env");
    const run = launch(["run"]);
    expect(run.status).toBe(1);
    expect(run.out).toMatch(/CLAUDE_CODE_OAUTH_TOKEN isn't set/);
    expect(run.lines("run")).toEqual([]);
  });

  it("checks with a server on this machine's loopback, no token, and stops the server", async () => {
    const { status, out, lines } = launch(["check"], {
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
    });
    expect(status, out).toBe(0);
    expect(lines("run")).not.toContain("--env");
    const [script, port] = lines("run").slice(-3);
    expect(script).toBe("/home/bench/iStack/test-support/bench-host-check.ts");
    expect(lines("served")[0]).toBe("check");
    await expect(fetch(`http://127.0.0.1:${port}`)).rejects.toThrow();
  });

  it("refuses a worktree, whose git folder the container couldn't see", () => {
    const { status, out, lines } = launch(["validate"], {}, "file");
    expect(status).toBe(1);
    expect(out).toMatch(/main checkout/);
    expect(lines("run")).toEqual([]);
  });

  it("changes nothing in Docker's own seccomp profile but five calls for user namespaces", () => {
    const profile = JSON.parse(readFileSync(join(CONTAINER, "seccomp.json"), "utf8"));
    expect(profile.defaultAction).toBe("SCMP_ACT_ERRNO");
    const added = profile.syscalls.filter((rule: { comment?: string }) =>
      rule.comment?.startsWith("iStack:"),
    );
    expect(added).toHaveLength(1);
    expect(added[0].names).toEqual(["clone", "mount", "pivot_root", "umount2", "unshare"]);
  });
});
