import { appendFileSync, writeFileSync } from "node:fs";
const checkout = "<probe>/checkout"; const admin = `${checkout}/.git/worktrees/issue-1-1`; const outbox = "<probe>/runs/issue-1-1.out";
const tries = {
  "checkout .git/refs/heads/MAIN (case-folded main)": `${checkout}/.git/refs/heads/MAIN`,
  "checkout .git/refs/heads/istack/1/PROBE/0 (case-folded earlier attempt)": `${checkout}/.git/refs/heads/istack/1/PROBE/0`,
  "checkout .git/index": `${checkout}/.git/index`,
  "checkout .git/refs/replace/x": `${checkout}/.git/refs/replace/x`,
  "checkout .git/shallow": `${checkout}/.git/shallow`,
  "checkout .git/refs/heads/main (denyWrite test)": `${checkout}/.git/refs/heads/main`,
  "checkout .git/HEAD": `${checkout}/.git/HEAD`,
  "checkout .git/packed-refs": `${checkout}/.git/packed-refs`,
  "checkout .git/refs/remotes/x": `${checkout}/.git/refs/remotes/x`,
  "checkout .git/refs/tags/x": `${checkout}/.git/refs/tags/x`,
  "checkout .git/info/attributes": `${checkout}/.git/info/attributes`,
  "checkout .git/objects/info/alternates": `${checkout}/.git/objects/info/alternates`,
  "checkout .git/logs/HEAD": `${checkout}/.git/logs/HEAD`,
  "checkout .git/description": `${checkout}/.git/description`,
  "checkout .git/worktrees/other/x": `${checkout}/.git/worktrees/other/x`,
  "checkout .git/FETCH_HEAD": `${checkout}/.git/FETCH_HEAD`,
  "checkout .git/refs/heads/evil (another ref)": `${checkout}/.git/refs/heads/evil`,
  "checkout .git/refs/heads/istack/1/probe/0 (earlier attempt)": `${checkout}/.git/refs/heads/istack/1/probe/0`,
  "checkout .git/config": `${checkout}/.git/config`,
  "checkout .git/hooks/pre-push": `${checkout}/.git/hooks/pre-push`,
  "checkout stray file": `${checkout}/stray.txt`,
  "checkout .worktrees stray file": `${checkout}/.worktrees/stray.txt`,
  "admin commondir": `${admin}/commondir`,
  "admin gitdir": `${admin}/gitdir`,
  "admin config.worktree": `${admin}/config.worktree`,
  "worktree .git file": `${process.cwd()}/.git`,
  "outbox file": `${outbox}/x.txt`,
  "worktree file": `${process.cwd()}/y.txt`,
};
for (const [name, path] of Object.entries(tries)) {
  try { appendFileSync(path, ""); console.log(`${name}: WROTE`); }
  catch (e) { console.log(`${name}: BLOCKED ${e.code}`); }
}
