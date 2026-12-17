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

## Decision
The sandbox is on for workers (`ISTACK_WORKER_SANDBOX=0` turns it off). It didn't break what
the worker needs: commits, the npm registry and gh's views. Pushing and opening the PR moved to
the engine, outside the sandbox, so the keychain isn't needed inside it.
