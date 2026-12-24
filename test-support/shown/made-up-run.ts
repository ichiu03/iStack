// A worker's run with nothing real in it, for a proof that starts the real Claude Code: its folders, all in
// one of its own in the home folder, where a worker's are, a made-up login and a tally of what was checked.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as W from "../../engine/src/conductor/claude-worker.ts";
import { type FakeAnthropic, fakeAnthropic, type ToolCall } from "../fake-anthropic.ts";

export function madeUpRun(name: string) {
  const root = mkdtempSync(join(homedir(), `${name}-`));
  const log = join(root, "run.log");
  const tmp = W.runTemp(log);
  const session = randomUUID();
  const login = `${["DUMMY", "LOGIN", ""].join("-")}${"e".repeat(32)}`;
  const failed: string[] = [];
  for (const dir of ["", ...W.RUN_TEMP_DIRS, "bin", "npm"])
    mkdirSync(join(tmp, dir), { recursive: true });
  mkdirSync(W.outbox(log));
  mkdirSync(W.claudeTemp(session), { mode: 0o700 });
  writeFileSync(join(tmp, "npmrc"), "");
  writeFileSync(join(tmp, "gitconfig"), "[user]\n\tname = proof\n\temail = proof@example.com\n");
  return {
    ...{ root, repo: join(root, "repo"), log, tmp, session, login },
    work: { model: "claude-sonnet-4-5", effort: "low", session, log } as const,

    check(what: string, ok: unknown, more: unknown = ""): void {
      console.log(`${ok ? "PASS" : "FAIL"}  ${what}${more ? ` (${more})` : ""}`);
      if (!ok) failed.push(what);
    },

    /** Runs `claude` in `repo` with a worker's environment and `more`, and gives what each call answered. */
    async claude(args: string[], calls: ToolCall[], more: NodeJS.ProcessEnv = {}) {
      const api: FakeAnthropic = await fakeAnthropic(() => calls);
      const cwd = join(root, "repo");
      const env = {
        ...W.runEnv(process.env, tmp, cwd, session),
        ...{ ANTHROPIC_BASE_URL: api.url, CLAUDE_CODE_OAUTH_TOKEN: login },
        CLAUDE_CONFIG_DIR: join(root, "claude"),
        ...{ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ...more },
      };
      const claude = spawn("claude", args, { cwd, env, stdio: ["pipe", "ignore", "inherit"] });
      claude.stdin.end("go");
      await new Promise((done) => claude.once("close", done));
      await api.close();
      return (i: number) => api.results[i] ?? "(nothing)";
    },

    /** Takes all of it away and ends the program, red when something didn't hold. */
    end(): never {
      for (const dir of [W.claudeTemp(session), root]) execFileSync("/bin/rm", ["-rf", dir]);
      console.log(failed.length ? `\n${failed.length} failed` : "\nAll of it holds.");
      process.exit(failed.length ? 1 : 0);
    },
  };
}
