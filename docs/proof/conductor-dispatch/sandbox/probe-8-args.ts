import { claudeArgs, sandboxWrites } from "~/iStack/.worktrees/conductor-dispatch/engine/src/conductor/claude-worker.ts";
const P = "<probe>";
const run = { model: "claude-sonnet-5", effort: "low" as const, session: crypto.randomUUID(), log: `${P}/runs/issue-1-1.log` };
const sandbox = sandboxWrites(`${P}/checkout/.git`, `${P}/checkout/.git/worktrees/issue-1-1`, "istack/1/probe/1", ["refs/heads/main", "refs/heads/istack/1/probe/0", "refs/heads/istack/1/probe/1"]);
process.stdout.write(JSON.stringify(claudeArgs(run, 0.5, ["test"], sandbox)));
