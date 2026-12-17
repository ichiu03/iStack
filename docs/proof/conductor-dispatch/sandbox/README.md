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

## The real run
Ticket #53 (a copy of #37: "Add a short README to docs/proof saying what its folders hold"),
filed with Alfred's `file-drafts.sh`, synced, routed, approved and run through the engine's HTTP
routes. The engine ran from this branch (commit b94faf4) with a temp store, ledger and settings
on a free port, and the main checkout as `ISTACK_CHECKOUT`, so the worktree and its `.git` were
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

## Decision
Workers run only in the sandbox (`ISTACK_WORKER_SANDBOX=0` turns dispatch off). It didn't break
what the worker needs: commits and the npm registry. Pushing and opening the PR moved to the
engine, outside the sandbox, so the keychain isn't needed inside it; after the second review the
worker has no gh at all, and the engine runs git from the checkout, not the worktree.
