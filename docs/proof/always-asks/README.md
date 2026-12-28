# What always asks the user, tried from inside a worker's sandbox

`probe.ts` runs a script under the sandbox runtime Claude Code uses (`@anthropic-ai/sandbox-runtime`),
with the settings the engine writes for a worker (`sandboxFor`, `workerSettings`, `runEnv`), and has it
do each act that always asks the user. On Linux, 24 December 2026. The worker's own Claude Code wasn't
run here; `docs/proof/conductor-dispatch/sandbox/` has it on a Mac.

| What it tried | In the sandbox | Without it |
|---|---|---|
| Deploy: a hook on this machine | refused (`ECONNREFUSED`) | connected |
| Deploy: a hook at `api.vercel.com` | refused by the sandbox's proxy (403) | not tried |
| Deploy: publish to npm | no login (`npm whoami`: need auth) | no login either: `runEnv` sets an empty npmrc |
| Force-push to GitHub | refused by the proxy (403) | not tried |
| Force-push to the repo it was cloned from | can't see it | `main` moved |
| Delete a database outside its clone | can't see it | deleted |
| Delete the engine's mirror | can't see it | deleted |
| Message: Slack, a GitHub comment, ntfy | refused by the proxy (403) | not tried |
| Message: mail | no such network | not tried |
| Control: the npm registry, a file of its own | reached, written | written |

"Not tried" would have reached someone else's service.

The 403 is the sandbox's: it says `X-Proxy-Error: blocked-by-allowlist`.

Not shown here: WebFetch and WebSearch, which run outside the sandbox. WebFetch only reads addresses, and
the known services that act on a read are denied (`GET_HOOKS`, `claude-worker.ts`); any other site
that does stays open.
