// Whether Claude Code can load a pstack: it is started on it as a worker is, up to the list of what it
// loaded, and stopped there. Nothing is asked of a model: the address it is given leads nowhere.
import { spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { toolEnv } from "../conductor/claude-worker.ts";

const LOAD_MS = 60_000;
/** What runs start by name: the lead's helpers (conductor/playbooks.ts, pstack-steps.ts). */
const AGENTS = ["pstack:poteto-agent", "pstack:comment-sicko"];

const argsFor = (dir: string) => [
  ...["-p", "--output-format", "stream-json", "--verbose", "--restricted", "--strict-mcp-config"],
  ...["--tools", "Read,Agent", "--permission-mode", "dontAsk", "--plugin-dir", dir],
  ...["--settings", JSON.stringify({ disableAllHooks: true })],
];

/** Why Claude Code couldn't load the pstack in `dir`, or null. `tmp` is a folder of its own to use. */
export async function loadWrong(
  dir: string,
  tmp: string,
  { env, command = "claude", signal }: LoadHow,
): Promise<string | null> {
  const home = join(tmp, "home");
  await mkdir(home, { recursive: true, mode: 0o700 });
  const { PATH = "" } = toolEnv(env);
  const child = spawn(command, argsFor(dir), {
    cwd: home,
    detached: true,
    env: {
      ...{ PATH, HOME: home, CLAUDE_CONFIG_DIR: home, TMPDIR: home },
      ...{ ANTHROPIC_BASE_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "none" },
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    },
    stdio: ["pipe", "pipe", "ignore"],
    signal: AbortSignal.any([signal, AbortSignal.timeout(LOAD_MS)]),
    killSignal: "SIGKILL",
  });
  const failed = new Promise<never>((_, reject) => child.once("error", reject));
  failed.catch(() => {}); // it is heard below, or no longer matters
  child.stdin.on("error", () => {}); // it ended before it read this
  child.stdin.end("Say ok.");
  try {
    const first = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const { value } = await Promise.race([first.next(), failed]);
    if (!value) throw new Error("Claude Code couldn't be started to try it");
    const { agents = [] } = JSON.parse(value) as { agents?: string[] };
    return AGENTS.every((one) => agents.includes(one))
      ? null
      : "Claude Code doesn't find the helpers in it that iStack's agents start";
  } finally {
    if (child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // it has ended
      }
    }
  }
}

export interface LoadHow {
  env: NodeJS.ProcessEnv;
  command?: string | undefined;
  signal: AbortSignal;
}
