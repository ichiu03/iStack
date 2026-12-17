# Tracker port and read-only Jira intake

> **Parked (the user, 2026-12-17):** Jira is only needed for work use, not personal use, so this isn't
> being built now. One answer is recorded: no status comment on the BA's story. Revisit before using
> iStack at a workplace with Jira.

Status: design, not built. Build starts once conductor phase 4 (dispatch, budgets, attempts) lands.

## Why
- The user: "Every single layer should be agnostic." iStack should run the same on a workplace
  laptop where a business analyst owns the stories in Jira.
- iStack should "pull in the story", then make its own issues where the team allows it, "or do it
  locally, depending on the restrictions of the repository and of the team."
- Decided 2026-12-17 (`docs/vision.md`): where someone else owns the stories, iStack only reads them.
  Alfred splits a story into iStack's own work tickets linked back to it. At most, iStack posts a
  status comment on the story.

Today the conductor speaks GitHub directly: `engine/src/conductor/sync.ts` lists open
`status:triage` issues through `gh` and keys every row by `(repo, number)`
(`engine/src/conductor/store.ts`, `Ticket` and `TicketKey` in `engine/src/api.ts`).

## 1. The port

One tracker plays one of two roles:
- **Intake:** where stories come from. Someone else may own it, and it may be read-only.
- **Work:** where iStack's own tickets live, in Alfred's schema
  (`.claude/skills/alfred/ticket-schema.md`). The conductor syncs and routes only these.

Today GitHub Issues plays both roles. The port is the same interface for both roles. Each
adapter states what it can do, and the workplace setting can turn that down, never up.

```ts
/** "github:owner/name", "local", or "jira:<alias>" (the alias names a site in machine settings). */
type TrackerId = string;
/** "42" on GitHub, "L-7" locally, "ABC-123" in Jira. A string, so every tracker fits. */
interface TicketRef { tracker: TrackerId; key: string }

interface Capabilities {
  comment: boolean;   // may post or edit its own status comment
  create: boolean;    // may file new tickets (Alfred)
  setStatus: boolean; // may change a ticket's status or labels; only ever on iStack's own tickets
}

interface TrackerTicket {
  ref: TicketRef;
  url: string | null;
  title: string;
  body: string;                       // Markdown; Jira's rich text (ADF) is converted on read
  fields: { type: string | null; risk: string | null; size: string | null; complexity: string | null };
  source: "open" | "closed" | "unlabelled" | "gone"; // today's `github` values: in the query, closed, left the query, gone
  parent: TicketRef | null;           // the story a work ticket was split from
  filed_at: string;
}

interface Tracker {
  id: TrackerId;
  capabilities: Capabilities;         // the adapter's, intersected with the machine setting
  listCandidates(): Promise<TrackerTicket[]>; // the configured query, every page, or it throws
  read(key: string): Promise<TrackerTicket | "gone">;
  comment?(key: string, markdown: string): Promise<void>;  // present only if capabilities.comment
  setStatus?(key: string, status: string): Promise<void>;  // present only if capabilities.setStatus
  create?(draft: { title: string; body: string; labels: string[]; parent: TicketRef | null }): Promise<TicketRef>;
}
```

- Reading is always on. Read-only is every capability off.
- A method the capabilities turn off is absent, not a no-op. Calling code checks first, so a
  read-only setup can't write by accident. The fake server in the tests checks this too (section 7).
- `syncTickets` becomes `sync(store, tracker)`. It keeps today's rules: every call succeeds before
  one transaction writes, it never deletes, and a second sync changes nothing.
- Alfred's `file-drafts.sh` calls `create` through the engine (`pnpm conductor file …`) instead of
  `gh issue create`, so one script files to GitHub or to the local store.

### Keys: `(repo, number)` to `(tracker, key)`

A Jira key (`ABC-123`) or a local key can't go in `number INTEGER NOT NULL`, and SQLite can't change
a primary key in place. So one migration rebuilds the keyed tables. Foreign keys aren't enforced
today (no `PRAGMA foreign_keys`), so the order of the copy doesn't matter.

```sql
-- appended to MIGRATIONS after phase 4's attempts migration; shipped entries stay untouched
CREATE TABLE tickets_v2 (
  tracker TEXT NOT NULL, key TEXT NOT NULL,
  title TEXT NOT NULL, type TEXT, risk TEXT, size TEXT, complexity TEXT,
  state TEXT NOT NULL,
  source TEXT NOT NULL,                       -- was `github`; same four values
  parent_tracker TEXT, parent_key TEXT, url TEXT,
  filed_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (tracker, key)
) STRICT;
INSERT INTO tickets_v2 (tracker, key, title, type, risk, size, complexity, state, source,
                        filed_at, created_at, updated_at)
  SELECT 'github:' || repo, CAST(number AS TEXT), title, type, risk, size, complexity, state,
         github, filed_at, created_at, updated_at FROM tickets;
DROP TABLE tickets; ALTER TABLE tickets_v2 RENAME TO tickets;
-- the same for routes and attempts: (repo, number) becomes ('github:' || repo, CAST(number AS TEXT))
```

- It runs in the existing migration transaction, so it lands whole or not at all. Before it runs,
  the engine copies `conductor.db` to `conductor.db.v<N>.bak` once.
- The API takes `{tracker, key}`. For one release it also accepts `{repo, number}` and maps it
  across, so the existing tests keep judging without being edited. Responses carry both `source`
  and the old `github` field until the app moves over.
- Ledger rows (`engine/src/ledger/ledger.ts`) hold `ticket: number`. A new schema version adds
  `ticket_ref` (`"github:owner/name#42"`, `"local#L-7"`). Old rows still read.

## 2. Modes

```mermaid
flowchart LR
  subgraph A["(a) GitHub only: today"]
    GA[GitHub Issues<br/>intake + work] -->|sync| SA[(ticket store)]
  end
  subgraph B["(b) Jira read-only, local work tickets"]
    JB[Jira story<br/>owned by the BA] -->|read| AB[Alfred splits]
    AB -->|create| LB[(local tickets)]
    LB -->|sync| SB[(ticket store)]
    SB -.->|optional status comment| JB
  end
  subgraph C["(c) Jira intake, GitHub work tickets"]
    JC[Jira story] -->|read| AC[Alfred splits]
    AC -->|create| GC[team's GitHub Issues]
    GC -->|sync| SC[(ticket store)]
    SC -.->|optional status comment| JC
  end
```

| | Intake | Work tickets | Writes to the story | Who sees iStack's tickets |
|---|---|---|---|---|
| (a) | GitHub Issues | the same GitHub issues | n/a (iStack's own) | anyone with the repo |
| (b) | Jira, read-only | local store (`tracker = local`) | none, or one status comment | only this machine |
| (c) | Jira, read-only | GitHub Issues in the team's repo | none, or one status comment | the team |

- **What syncs where.** Stories go one way, Jira to the engine, and only when Alfred or the user
  asks. The engine keeps a small `stories` table (ref, title, url, `source`, the comment id it
  posted, last seen). Stories are never routed. Only work tickets enter `tickets`, each with
  `parent` set to its story.
- **Local store (b).** A `local_tickets` table in the same SQLite file holds the title, Markdown
  body and fields. Keys are `L-1`, `L-2` and so on. Its fields come from the body's `###` sections,
  the same ones the issue form produces, so the routing rules don't change.
- **Briefs.** Today a worker reads its ticket with `gh issue view`. With a local or Jira-sourced
  ticket, the conductor writes the brief from the store instead. The worker gets the work ticket
  as text, never tracker access.
- **Status comment (optional).** When `comment` is on, iStack posts one comment per story and edits
  it from then on, so it never posts a stream. It says how many work tickets there are, how many
  have merged, and the PR links. It never includes transcripts, costs or agent output. iStack never
  changes the story's status, fields or assignee.
- **Mode (c) guard.** Before `create` files into a GitHub repo for a Jira-sourced story, the
  adapter checks `gh repo view --json visibility`. It refuses a public repo and refuses iStack's
  own repo, so a workplace story can't land somewhere public.

## 3. Mapping Jira fields to the ticket schema

The story is input for Alfred, not a ticket. Fields that map are hints. Alfred decides each work
ticket's labels and fills what the story lacks in the drafts, never in Jira.

| Ticket schema | From Jira | Notes |
|---|---|---|
| Title, Goal, Why | `summary`, `description` | Alfred rewrites per work ticket. The story's own text goes in Context as a link. |
| Type | `issuetype.name`, through a per-site map (`Bug` → bugfix, `Story` → feature, `Spike` → research) | A hint only. Each split ticket gets its own type. |
| Size | story points: a custom field whose id differs per site | A hint only. Story points measure the whole story. iStack's S/M is per work ticket, so Alfred sizes after splitting. |
| Risk | none; `components` or `labels` can hint | Set by Alfred from `.istack/risk.yaml` against Files likely touched, as today. `file-drafts.sh` still refuses a risk below a path rule. |
| Complexity | none | Alfred rates it with the rubric, as today. |
| Done criteria | acceptance criteria: a custom field, or a heading inside `description` (set per site) | Alfred rewrites each criterion as an outcome plus a check. When there are none, Alfred asks the user, not the BA. |
| Context | the story URL, its parent epic, linked issues | Links only. Attachments aren't fetched in v1. |
| Depends on | issue links of type "blocks" | Shown to Alfred and the user. Mapped only when the target is also split. |

Jira returns rich text as ADF (Atlassian Document Format). The adapter converts headings, lists,
paragraphs, code and links to Markdown, and turns anything else (media, mentions, macros) into a
placeholder. Story text is untrusted input: Alfred treats it as data, and the user approves the
split before anything is filed.

## 4. Configuration

All workplace detail is a machine setting in `~/.istack/settings`, never in the repo. The keys
follow the existing `key=value` format and lock (`engine/src/settings.ts`):

```text
tracker.intake=jira:work                # or github:<owner/name>
tracker.work=local                      # or github:<owner/name>
tracker.jira.work.site=<site>.atlassian.net
tracker.jira.work.cloud_id=<uuid>       # scoped tokens go through api.atlassian.com/ex/jira/<cloudId>
tracker.jira.work.email=<user email>
tracker.jira.work.jql=<the candidate query>
tracker.jira.work.capabilities=read     # or read,comment
tracker.jira.work.field.points=customfield_NNNNN
tracker.jira.work.field.acceptance=customfield_NNNNN   # or description:<heading text>
tracker.jira.work.type.Bug=bugfix
```

- The token goes in the macOS Keychain, never the settings file or an env var. The user stores it
  once with `security add-generic-password -s istack.tracker.jira.work -a <email> -w`, which
  prompts for the token so it stays out of shell history. The engine reads it with
  `security find-generic-password -s … -w` for each sync and keeps it only in memory.
- `.istack/agents.yaml` (in the repo) names no tracker. A project says nothing about where its
  tickets come from, so the same checkout runs at home or at work.
- An app settings screen edits these keys later. v1 is the file plus a `pnpm conductor tracker check`
  that prints what it can reach and which capabilities are on, and never prints the token.

## 5. The public-repo rule

The repo is public (`docs/vision.md`, 2026-12-16). Nothing in it names an employer, site, project
key, custom field id, JQL or status name. Fixtures and the fake server use made-up values
(`example.atlassian.net`, project `DEMO`, `customfield_10001`). Each PR for this work says in its
Risk section that the diff holds no workplace detail, and its reviewer checks that.

## 6. Security

- **Read-only by default.** Use a scoped API token
  ([Atlassian](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/)).
  Give it `read:jira-work`, the classic scope for search and reading issues, or the granular read
  scopes the API reference lists for those operations. Add `write:comment:jira` only when comments
  are on. Never add `write:jira-work`: it also lets the token create, edit and delete issues.
  Tokens last at most a year and are revoked after 90 days unused, so `tracker check` warns before
  expiry.
- **The user's own identity.** The token acts as the user, so Jira's own permissions still apply,
  and the scopes narrow them further. Anything iStack writes shows as the user's work.
- **What the org admin controls.** A user can make an API token without an admin. An org can block
  user API tokens or force expiry in its authentication policy
  ([block user API token access](https://support.atlassian.com/security-and-access-policies/docs/set-api-token-access/)).
  OAuth 2.0 (3LO) needs an app registered in the developer console. It appears under the admin's
  Connected apps, and the admin can remove it there
  ([3LO](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/)). Its refresh
  tokens rotate, so each new one has to be stored on every refresh. Use the token first, and
  build 3LO only if a workplace blocks tokens.
- **A worker must never get** the token, the Keychain item, the settings file, the engine's port,
  or any tracker access. It gets the brief text. Its allowed actions (conductor phase 4) don't
  change: a worker never reads Jira itself.
- **Logs.** `engine.log` never records an auth header, token or story body, only refs, counts and
  HTTP status. The ledger stays numbers and ids.
- **Rate limits.** API-token traffic is governed by burst limits (100 GET/s per endpoint on paid
  plans). The hourly points quota applies to OAuth and app traffic
  ([rate limiting](https://developer.atlassian.com/cloud/jira/platform/rate-limiting/)). One sync
  is one JQL search with only the needed fields, paged by `nextPageToken`, so it stays far below
  either. On 429, wait at least `Retry-After`, back off with jitter, and fail the sync after four
  tries. A failed sync leaves the store as it was.
- **API facts the adapter relies on**
  ([OpenAPI spec](https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json)):
  - search is `GET`/`POST /rest/api/3/search/jql`; the old `/rest/api/3/search` is being removed
    ([CHANGE-2046](https://developer.atlassian.com/changelog/#CHANGE-2046),
    [KB](https://confluence.atlassian.com/jirakb/run-jql-search-query-using-jira-cloud-rest-api-1289424308.html))
  - the JQL must be bounded
  - results can lag a write (`reconcileIssues` exists for that)
  - comments are `POST /rest/api/3/issue/{key}/comment` with an ADF body and need the user's
    *Add comments* permission

## 7. Build plan

Each phase is a ticket filed through Alfred, in order, each in its own worktree.

```mermaid
flowchart LR
  P4[conductor phase 4] --> T1[T1 port + key migration] --> T2[T2 local work tracker]
  T1 --> T3[T3 Jira read adapter + fake Jira]
  T2 --> T4[T4 Alfred story intake]
  T3 --> T4 --> T5[T5 status comment + mode c guard]
```

| Phase | Done when | Proof | Review |
|---|---|---|---|
| **T1** Port and `(tracker, key)` migration. GitHub adapter behind the port. No change in behaviour. | Every store row survives the migration, and the old API key shape still works. | Differential test: old `syncTickets` against the new GitHub adapter on the same fake `gh` output, with the same store contents. A migration test from a fixture at the current version. The existing suite passes unedited. | Strong: migration, slow-down |
| **T2** Local work tracker. | A draft filed with `--to local` appears in the store, gets routed, and its brief comes from the store. | e2e: draft → local → sync → route. Idempotency property test, as for GitHub sync. | Standard |
| **T3** Jira read-only adapter, Keychain read, settings keys, ADF → Markdown. | `listCandidates` and `read` return mapped stories. With `capabilities=read`, no write request is ever sent. | Tests against a fake Jira server (Node `http` on localhost, made-up data). It covers pagination by `nextPageToken`, 429 with `Retry-After`, 401, a field missing from the map, and a deleted issue. The server records every method and path, and a test fails on any write. Property test: ADF → Markdown never throws and keeps every text node. Then one real read-only run by the user at the workplace laptop, with output pasted locally, not committed. | Strong: auth, external service |
| **T4** Alfred story intake. | Alfred reads a story, splits it, and files tickets to the work tracker with `parent` set. The story is unchanged. | e2e on the fake server: story → drafts → filed local, with parent links. The fake server saw zero writes. | Standard |
| **T5** Status comment and the mode (c) guard. | With `comment` on, there is one comment per story, edited on change. With it off, zero writes. Filing to a public repo or to iStack's own repo is refused. | Fake-server e2e for comment create, then edit. A fake `gh` returning `PUBLIC` makes filing fail with a clear message. | Strong: writes to someone else's tracker |

Build T1 first, right after phase 4 merges, so one migration covers `tickets`, `routes` and
`attempts`. T3 can run in parallel with T2. Linear isn't built. It only checks the port's shape
(below).

### Shape check against Linear
Linear fits without changing the port:
- **API:** GraphQL at `https://api.linear.app/graphql`
  ([docs](https://linear.app/developers/graphql)).
- **Keys:** issues have a UUID and an identifier like `ENG-123`, so `key` is a string.
- **Auth:** a personal API key, sent as the plain `Authorization` header.
- **Scopes:** `read` is the default, and `comments:create` and `issues:create` are separate
  ([OAuth scopes](https://linear.app/developers/oauth-2-0-authentication)). These map one-to-one
  onto `comment` and `create`.
- **Rate limits:** 2,500 requests an hour per user for API keys, with 429 and `Retry-After`
  ([rate limiting](https://linear.app/developers/rate-limiting)), the same retry path as Jira.

## 8. Open questions for the user
Each has a recommended default. Until the user answers, the default stands.
1. **Status comment on the BA's story.** Default: off. When it's on, there's one comment, edited in
   place, with counts and PR links only.
2. **Auth.** Default: a scoped API token in the Keychain. OAuth 3LO is built only if a workplace
   blocks tokens.
3. **Where work tickets live when the intake is Jira.** Default: local (mode b). Mode (c) is a
   per-workplace opt-in once the team says yes.
4. **Which stories count as candidates.** Default: the user's own JQL in settings, starting from
   `assignee = currentUser() AND statusCategory != Done`.
5. **When stories are read.** Default: on demand, when the user opens Alfred's intake or presses
   Sync. No background polling in v1, and Alfred never splits a story without being asked.
6. **Local tickets and teammates.** Default: personal, on this machine only. An export to Markdown
   comes later if teammates need to see them.
