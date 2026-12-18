# Worker pre-install: a sandboxed worker's `pnpm test` and `pnpm lint`

Real probe, 2026-12-18, Claude Code 2.1.347, `claude-sonnet-5` at effort low, with the engine's
own `isolatedClone`, `runEnv`, `sandboxFor` and `claudeArgs` (`probe.ts`). The clone is of this
branch's head (from a bare copy of the worktree). The worker was told to run `pnpm lint` and
`pnpm test engine/test/registry.test.ts` (Alfred's shell tests, then one Vitest file) and report
their ends. Paths are shortened (`<probe>`, `~`); nothing else is edited.

| Variant | Pre-install | `pnpm lint` | `pnpm test …` |
|---|---|---|---|
| `probe-with.txt` | the engine's (`preinstall`): `--frozen-lockfile --ignore-scripts --ignore-pnpmfile`, store in the run's temp folder, files copied | exit 0: Biome checked 132 files, `tsc` passed | exit 0: Alfred's tests passed, Vitest 4 of 4 |
| `probe-without.txt` | none (as before this PR) | exit 127: pnpm's own install before the script can't take its store lock in the sandbox (`Operation not permitted`), then `biome: command not found` | exit 127: `vitest: command not found` |

Run: `node docs/proof/worker-preinstall/probe.ts <with|without> "$PWD"` from the repo root (uses
the Claude subscription; about $0.10 a run).
