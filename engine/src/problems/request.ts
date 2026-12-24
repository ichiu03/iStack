// A problem's draft as a request of Alfred's, which is what his code that files drafts takes.
import type { AlfredRequest } from "../alfred/rows.ts";
import type { Problem } from "./rows.ts";

export function asRequest({ id, repo, draft, base, tries, ...owner }: Problem): AlfredRequest {
  const { owner_pid, owner_started, work, pid, pid_started, dir } = owner;
  return {
    ...{ id, repo, base, tries, owner_pid, owner_started, work, pid, pid_started, dir },
    ...{ phase: "filing", messages: [], question: null, drafts: draft ? [draft] : [], drafted: 0 },
    ...{ revises: base?.number ?? null, filed: {}, error: null, public_repo: true, ms: 0 },
  };
}
