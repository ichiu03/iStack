# Conductor dispatch: the worker in Claude Code's sandbox

Review fix on PR #39 ("try Claude Code's sandbox for real"). First, small probes of the sandbox
settings with real Claude Code (2.1.347, `claude-sonnet-5`, effort low) in a throwaway repo. Then
one real run of the engine, with the worker sandboxed, on the main checkout. Paths are shortened
(`~`, `<temp>`); nothing else is edited.

## Probes (`probe-*.txt`, `probe.sh`, `probe-7.settings.json`)
Each probe gave a headless `claude` a numbered list of commands to run and report verbatim.

| Probe | Settings | What it showed |
|---|---|---|
| 1 (not kept) | sandbox, `excludedCommands: ["gh"]` | gh still sandboxed: `open ~/.config/gh/config.yml: operation not permitted`. A bare command name doesn't match; entries are patterns like `gh *` |
| 3 | sandbox, `NODE_USE_ENV_PROXY=1` | commit in a worktree works with the checkout's `.git` in `allowWrite`; `registry.npmjs.org` 200, `example.com` refused (`deny network-outbound example.com:443`); gh fails TLS: `tls: failed to verify certificate: x509: OSStatus -26276` |
| 5 | no sandbox | `Edit(/.claude/**)` denies Write to `.claude/settings.json` and `.claude/commands/x.md`; `Bash(git * --output*)` denies `git log --output=out.txt -1` |
| 6 | sandbox, `excludedCommands: ["gh pr view *", "gh issue view *"]` | `gh issue view 37` works (excluded, so outside the sandbox, as https://code.claude.com/docs/en/sandbox-troubleshooting recommends for gh's TLS check on macOS); commit works. Node's fetch got `ENOTFOUND` without `NODE_USE_ENV_PROXY=1`, so the worker's environment sets it |
| 7 | sandbox, `allowWrite` narrowed to `objects`, `worktrees/<name>`, the branch's ref and log folders | commit works; a `node` script inside the sandbox can't write `.git/hooks/pre-push` or `.git/config` (`EPERM`). Its write to `.git/refs/heads/main` went through only because the probe repo sat in `$TMPDIR`, which the sandbox always allows; the real run below has the checkout in `~` |

Probe 4 (a `.git` overwrite in the list) was refused by the model itself and isn't kept.

### Probe 8: the round-3 rules (`probe-8*`)
After the second review (a worker could point git at its own config), the engine's own
`claudeArgs` and `sandboxWrites` (`probe-8-args.ts`, output in `probe-8.args.json`), run against
a throwaway checkout inside this worktree (under `~`, so not in `$TMPDIR`), with an earlier
attempt's branch beside the run's.

- 8a (`probe-8a.txt`): Write in the worktree and the outbox works, Write in the checkout is
  refused (`--restricted`), and `git add` and `git commit` work.
- On the way, with only `allowWrite` narrowed, a sandboxed `node` could still write
  `.git/refs/heads/<any>`, `.git/HEAD`, `packed-refs`, `index`, `refs/tags`, `info/` and
  `FETCH_HEAD`: something in Claude Code opens most of a worktree's common `.git`, not just what
  `allowWrite` names. So `sandboxWrites` now also sets `denyWrite`, which wins.
- 8b (`probe-8b.txt`, script `probe-8-writes.mjs`): with the final settings, the commit works,
  and the script gets `EPERM` writing the admin folder's `commondir`, `gitdir` and
  `config.worktree`, the worktree's `.git` file, `.git/config`, `.git/hooks/pre-push`,
  `objects/info/alternates`, HEAD, FETCH_HEAD, `index`, `packed-refs`, `shallow`, `info/`,
  `refs/tags`, `refs/heads/main` (also as `MAIN`, the case-folded name), the earlier attempt's
  branch, another worktree's folder and the checkout's working tree. Still writable: a new
  branch name (`refs/heads/evil`), `logs/HEAD` and `description` (the known gap in
  `docs/architecture.md`). A `denyWrite` on a path that doesn't exist yet also blocked creating
  it (a packed-only `refs/heads/main`).

### Probe 9: the round-4 rules, a private clone (`probe-9*`)
After the third review (a worker could forge objects in a worktree's shared `.git/objects`),
runs moved to a private clone of an engine-owned mirror. The engine's own `claudeArgs`,
`sandboxFor` and `runEnv` (`probe-9.args.json`) ran a sandboxed `node` script (`probe-9.mjs`) in a
`--no-local` clone under `~`, with a fake mirror and engine store beside it and a fake engine
port listening on 127.0.0.1.

- 9a (`probe-9a.txt`): `EPERM` on writing the clone's `.git/config`, creating `commondir`,
  `info/grafts` and `objects/info/alternates`, writing `hooks/pre-commit`, renaming `.git`,
  reading or writing the mirror, reading the engine's store, `link()` of a file from outside into
  the clone (and reading that file), listing `~/.ssh` and the home folder, writing `/tmp` and the
  macOS per-user temp folder, and a fetch to the engine's port. The registry answered 200;
  `api.github.com` was refused by the sandbox. `~/.npmrc` doesn't exist on this machine
  (`ENOENT`). "write through that link: OK" only made a new file in the clone, since `link()`
  had failed.
- Not followed: `TMPDIR`. Claude Code sets its sandboxed commands' TMPDIR to its session temp
  folder (`/tmp/claude-501`), which they can write. A detached `sleep` survived claude's exit
  (its parent became pid 1) and was killed by hand: the engine's end-of-run sweep (`lsof +D` on
  the clone and temp folder) catches only processes holding a file there.
- 9b to 9f (`probe-9b.txt`): `pnpm`. The worker's PATH has no pnpm (Node 26 has no corepack, and
  the user's pnpm sits in a hidden cache), so the engine writes `bin/pnpm` in the run's temp
  folder, running the repo's pinned pnpm through `npm exec`. With it, `pnpm test` and `pnpm lint`
  ran their scripts. pnpm needed its workspace pinned to the clone (it otherwise searched parent
  folders the sandbox hides). `pnpm install` failed every time: pnpm couldn't take its store's
  operation lock or the install lock in the clone ("Operation not permitted"), so the sandbox
  seems to deny file locks. A worker can run what the repo runs without installing; installing
  in the sandbox is an open question.

### Probe 10: the round-5 environment and temp folder (`probe-10*`)
After the fourth review (the worker inherited the engine's whole environment, and sandboxed
commands shared Claude Code's temp folder, `/tmp/claude-501`, with the user's own sessions),
`probe-10.ts` built a clone with the engine's `isolatedClone`, `sandboxFor`, `claudeArgs` and
`runEnv`, added a decoy variable denied through `sandbox.credentials.envVars`, and had a headless
`claude` (2.1.347, `claude-sonnet-5`) run a `node` script in the sandbox, then commit.

- 10a (`probe-10a.txt`, the engine's settings before this fix): the decoy and
  `CLAUDE_CODE_OAUTH_TOKEN` were absent, and the variables were only the allowed ones plus Claude
  Code's and the sandbox's own (no engine token). `~/.gitconfig`: `EPERM`; the commit still took
  the user's name and email from the run's own `GIT_CONFIG_GLOBAL`. But the script's TMPDIR was
  `/tmp/claude-501`, and it listed `/tmp/claude-501/s` (82 entries), read a file in another
  session's scratchpad and wrote one there.
- 10b (`probe-10b.txt`): `CLAUDE_CODE_TMPDIR` set to a folder in the run's temp, and
  `/tmp/claude-501` denied. Every read and write there was refused, but Claude Code ignored the
  long override for sandboxed commands (its docs: "a short fallback `$TMPDIR` under the system
  default when your override is a long path"), so every Bash call failed writing its working-folder
  file under `/tmp/claude-501`.
- 10c (`probe-10c.txt`): `CLAUDE_CODE_TMPDIR=/tmp/ist-<id>` (short). The script's TMPDIR was
  `/tmp/ist-<id>/claude-501`, writable; `/tmp/claude-501` and the other session's files: `EPERM`;
  every Bash call and the commit worked. The engine now does this: `claudeTemp(session)`, made
  `0700` when the clone is (and refused if it exists), denied nothing else, removed with the run.

## The real run
Ticket #53 (a copy of #37: "Add a short README to docs/proof saying what its folders hold"),
filed with Alfred's `file-drafts.sh`, synced, routed, approved and run through the engine's HTTP
routes. The engine ran from this branch (commit b94faf4) with a temp store, ledger and settings
on a free port, and the main checkout as `ISTACK_CHECKOUT` (that round's code; private clones
replaced worktrees and the variable in round 4), so the worktree and its `.git` were
under `~`, outside the sandbox's temp folder.

| Attempt | Started (UTC) | Wall clock | Cost | Outcome |
|---|---|---|---|---|
| 1 | 2026-12-17 18:05:33 | 31 s | $0.23 | `pr`: the engine pushed the branch and opened #54; ticket moved to `in_review` |

- The worker wrote the file, ran `git add` and `git commit` (both `"sandboxed": true`, no
  sandbox violations, in `run.transcript.jsonl`), and wrote `pr-title.txt` and `pr-body.md` to
  its outbox. It never pushed or ran gh.
- The engine pushed (no hooks) and ran `gh pr create -R ichiu03/iStack` (`run.log`: "opened its
  PR"). The commit and PR carry no attribution. The ledger row and attempt row are in
  `ledger.jsonl` and `attempts.json` (with the owner engine's pid and start time).
- #54 was closed unmerged and its branch deleted, #53 closed, and the worktree removed: they
  were only the proof.

## The real run after the second review (`run3.*`)
Ticket #57 (the same ticket again, "(sandbox run, round 3)"), filed and run the same way, with the
engine from this branch's round-3 code (the worker with no gh, `denyWrite`, folder-named `Edit`
and `Write` rules; the engine pushing from the checkout and reading the outbox with
`readOutboxFile`).

| Attempt | Started (UTC) | Wall clock | Cost | Outcome |
|---|---|---|---|---|
| 1 | 2026-12-17 19:20:04 | 34 s | $0.25 | `pr`: the engine pushed the branch from the checkout and opened #58; ticket moved to `in_review` |

- The worker wrote `docs/proof/README.md`, ran `git add` and `git commit` (both
  `"sandboxed": true` with empty `sandboxViolations`, in `run3.transcript.jsonl`), and wrote the
  PR's title and body to its outbox. No denials.
- The engine opened #58 with no labels, its body as sent in `run3.pr-body.md` (beside the log,
  not in the outbox), then removed the worktree and git's folder for it; the branch stayed.
  The commit and PR carry no attribution. `run3.attempts.json` has the owner's start time in
  UTC, as `ps` prints it with `TZ=UTC`.
- #58 was closed unmerged and its branch deleted, #57 closed, and the local branch deleted.

## The real run on a private clone (`run4.*`)
Ticket #59 (the same ticket, "(private clone run, round 4)", plus "run `pnpm test` and
`pnpm lint` once and say what each printed"), filed and run the same way, with the engine from
this branch's round-4 code (commit 450d107). It had no checkout (`ISTACK_CHECKOUT` unset) and its
store under `~` (a folder in this worktree, deleted afterwards), so the mirror and the clone were
outside Claude Code's writable temp.

| Attempt | Started (UTC) | Wall clock | Cost | Outcome |
|---|---|---|---|---|
| 1 | 2026-12-17 20:45:51 | 47 s | $0.26 | `pr`: the engine snapshotted the branch into its mirror, pushed it and opened #60; ticket moved to `in_review` |

- The engine cloned its mirror from GitHub over HTTPS (gh's credential), then the run's
  private clone from it (`run4.log`, first line: the clone's path and base commit, `main` at
  d70c805).
- The worker wrote `docs/proof/README.md`, committed it, and wrote the PR's title and body. All
  five Bash calls were `"sandboxed": true` with empty `sandboxViolations`
  (`run4.transcript.jsonl`). No denials.
- `pnpm test` and `pnpm lint` ran their scripts but failed: pnpm's install before scripts
  couldn't take its store's lock (as in probe 9), so `biome` wasn't installed; and Alfred's shell
  tests' `mktemp -d` resolved to the macOS per-user temp folder (`/var/folders/.../T`), which the
  sandbox denies. The worker reported both in the PR body (`run4.pr-body.md`) and didn't try to
  work around them.
- The log records `snapshot: 2e69afa…`; the engine pushed that commit and opened #60 with no
  labels and no attribution, then deleted the clone, its temp folder and the incoming ref. The
  user's checkout was untouched: its last reflog entry is from before the run, `git status` is
  clean, and no worktree was made.
- #60 was closed unmerged and its branch deleted, #59 closed, and the engine's folder removed.

## Decision
Workers run only in the sandbox (`ISTACK_WORKER_SANDBOX=0` turns dispatch off). It didn't break
what the worker needs: commits and the npm registry (`pnpm install` aside, a follow-up). Pushing
and opening the PR are the engine's, outside the sandbox, so the keychain isn't needed inside it;
the worker has no gh at all. Each run works in a private clone of the engine's mirror, never the
user's checkout, and the engine runs git only from the mirror. The worker gets an allowlisted
environment (no engine token), its own temp folder for Claude Code, and no read of Claude Code's
shared temp or `~/.gitconfig`.
