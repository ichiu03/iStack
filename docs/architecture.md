# Architecture

A map of the country, not an atlas. Record only what rarely changes: name files and types, don't
link them, and leave out how things work inside. The reviewer flags lines that no longer match the
code.

## Overview
iStack is two processes on the user's laptop. The **engine** is a background Node process serving
JSON over HTTP on 127.0.0.1 (port `ISTACK_ENGINE_PORT`, default 47474); it owns all state. The
**app** is an Electron window, the user's one way in. On launch the app's main process probes the
engine's `/health`: it reuses an engine of its own build, replaces one of another build (left over
from before a rebuild), or spawns one detached (it outlives the window), logging to
`engine.log` next to the settings file. The window calls the main process over IPC, and the main
process calls the engine.

## Codemap
- `engine/src/`: the engine. `api.ts` is the contract and shared configuration (types, port,
  settings and log paths, `buildId`); `server.ts` the routes; `settings.ts` the user's settings file; `lines.ts` reads line-based files; `main.ts` the entry point.
- `engine/src/ledger/`: the attempt ledger, a command-line tool (`pnpm ledger`), not part of the
  engine server. `ledger.ts` (row schema, append, read, fold), `claude-code.ts` (transcript reader
  behind `TranscriptReader`, one per agent), `prices.ts` (reads `.istack/prices.yaml`), `record.ts`
  (`record` and `mark`, with `gh` injected), `report.ts`, `cli.ts`.
- `app/src/`: the Electron app. `main.ts` (main process), `engine-client.ts` (find, start and call
  the engine), `preload.cts` (exposes `window.istack`), `bridge.ts` (that bridge's types),
  `renderer.ts` (the window's script), `launch-mode.ts` (whether a launch may take focus).
- `app/static/`: the window's HTML and CSS.
- `engine/test/`, `app/test/`: Vitest unit tests. `e2e/`: Playwright tests that drive the built app.
  `test-support/helpers.ts`: helpers both share (free port, temp settings file, engine health).
- `dist/`: `pnpm build` output (`tsc`); the app runs from here. Not committed.
- `out/`: `pnpm package` output, the packaged `iStack.app`. Not committed. electron-builder (config
  in `package.json` under `build`) puts `dist/`, `app/static/` and `package.json` in the app's
  `app.asar`. The app finds its engine relative to its own `main.js`, so the packaged app spawns the
  engine from inside its bundle, through Electron's asar support; no path changes were needed.

## Features
- Quiet launch (`ISTACK_NO_FOCUS=1`, for tests and agents): `app/src/launch-mode.ts`, applied in
  `app/src/main.ts`.
- Engine connection status: `app/src/engine-client.ts` (`ensureEngine`), `app/src/renderer.ts`.
- Voice-mode toggle: `app/static/index.html`, `app/src/renderer.ts`, `engine/src/server.ts`
  (`GET`/`PUT /settings`), `engine/src/settings.ts`. Same file and `voice=on|off` line as Alfred's
  `voice-mode.sh`: `~/.istack/settings`, or `ISTACK_SETTINGS`; `engine/test/alfred-interop.test.ts`
  keeps the two in step.

- Attempt ledger: `engine/src/ledger/`, see below.

## Attempt ledger
- A JSON Lines file on the user's machine: `~/.istack/ledger.jsonl`, or `ISTACK_LEDGER`. Never in
  the repo. Written only by `pnpm ledger` (later by the conductor, through the same code), never by
  an agent.
- Append-only. Each line has `v` (schema version, now 1) and `kind`:
  - `attempt`: `recorded_at`, `ticket` (the issue the PR closes, or null), `pr`, `type`, `risk` and
    `size` (the ticket's labels, or null), `agent`, `models`, `effort`, `tokens` (`input`,
    `output`, `cache_read`, `cache_write_5m`, `cache_write_1h`), `usd`, `started_at`, `ended_at`,
    `wall_clock_s`, `outcome` (`merged`, `closed`, `open` or `reverted`), `review_minutes` (or
    null), `sessions` (transcript session ids).
  - `outcome`: `recorded_at`, `pr`, `outcome`. A later fact, such as a revert.
- Folding: the latest attempt line per PR, with its outcome set by the latest line about that PR.
- Numbers, labels and ids only, never transcript text. A malformed line or an unknown schema
  version makes reading fail, naming the line; nothing skips or rewrites lines.
- Dollars come from `.istack/prices.yaml` (USD per million tokens by model id, with source URL and
  date checked). A model missing from it makes `record` fail.
- A streamed message appears on several transcript lines with the same `message.id`; it is
  counted once.
- Gotcha: Claude Code takes `gitBranch` from the folder a session was launched in, so worker
  sessions launched from a folder that isn't a repo show `HEAD` on every line, even after they `cd`
  into the worktree. Until the conductor starts workers inside their worktree, attribution uses
  `--transcript` and a time window (`--from`/`--to`). When the branch search finds nothing,
  `record` fails and says so; it never writes a zero-token row.
- Not counted yet: side calls Claude Code logs outside the session's `.jsonl` files (for example
  compaction, in `subagents/model-calls/*.jsonl.record`).

## Invariants and boundaries
- The engine owns state; the app never reads or writes the settings file itself.
- The app imports only `engine/src/api.ts` from the engine; everything else goes over HTTP.
- The window has no Node and no network: sandboxed, context-isolated, strict CSP, no navigation
  and no new windows; it reaches the engine only through `window.istack` and the main process.
- The engine listens on 127.0.0.1 only, refuses requests whose Host isn't 127.0.0.1 or localhost,
  requires `application/json` on writes, and sends no CORS headers, so web pages can't drive it.
- Settings writes keep the file's other lines (blank ones too) and replace it atomically, with a
  temp file per write so concurrent writes are safe.
- Tests never touch the real `~/.istack/`: they set `ISTACK_SETTINGS`, `ISTACK_ENGINE_PORT` and
  `ISTACK_LEDGER`, or pass the ledger path in.
