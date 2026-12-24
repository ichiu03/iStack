// sweep (claude-adapter.ts) also stops what left a run and holds none of its folders: every program of
// a run inherits its Claude Code's own temp folder, which is that run's alone.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import { sweep } from "../src/conductor/claude-adapter.ts";
import { claudeTemp, runEnv } from "../src/conductor/claude-worker.ts";

/** A program at `/`, holding nothing, as one of `session`'s would be started. */
async function left(session: string, tail = "") {
  const env = runEnv(process.env, "/nowhere/tmp", "/nowhere/clone", session);
  env.CLAUDE_CODE_TMPDIR += tail;
  const child = spawn(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], {
    ...{ cwd: "/", env, detached: true, stdio: ["ignore", "pipe", "ignore"] },
  });
  await once(child.stdout as NodeJS.ReadableStream, "data");
  return child;
}

it("stops what a run left behind at `/`, and nothing of another run's", async () => {
  // As Claude Code hands it on to its own commands (2.1.358): with a folder of its own after it.
  const ours = [await left("feedf00d-1"), await left("feedf00d-1", "/claude-501")];
  const other = await left("feedf00e-1");
  const ends = ours.map((child) => once(child, "exit"));
  try {
    expect(await sweep([claudeTemp("feedf00d-1")])).toBe(2);
    for (const end of ends) expect(await end).toEqual([null, "SIGKILL"]);
    expect([other.exitCode, other.signalCode]).toEqual([null, null]);
  } finally {
    for (const child of [...ours, other]) child.kill("SIGKILL");
  }
});
