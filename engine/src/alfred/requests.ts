// Alfred's requests as they begin: one the user starts, or one that opens at drafts the engine made
// for their yes. See docs/architecture.md, "Alfred".
import { randomUUID } from "node:crypto";
import type { AlfredRequest, Draft } from "./rows.ts";

/** A request with nothing in it yet; `revises` is the ticket it changes, null for new ones. */
export const newRequest = (repo: string, revises: number | null): AlfredRequest => ({
  ...{ id: randomUUID(), repo, phase: "thinking", revises, messages: [], question: null },
  ...{ drafts: [], drafted: 0, base: null, filed: {}, tries: 0, error: null },
  // Public until GitHub says otherwise: the safer thing to tell the user.
  ...{ public_repo: true, ms: 0, work: null, pid: null, pid_started: null, copy: null, dir: null },
  ...{ owner_pid: 0, owner_started: "" },
});

/**
 * A request that opens at drafts the engine made, no claude asked: `say` stands above them, and like
 * any others they can be changed, filed or cancelled. Nothing is filed before the user's yes. Whoever
 * stores it makes sure that no request is under way.
 */
export const offered = (
  { repo, public_repo }: Pick<AlfredRequest, "repo" | "public_repo">,
  { say, drafts, at }: { say: string; drafts: Draft[]; at: string },
): AlfredRequest => ({
  ...newRequest(repo, null),
  ...{ phase: "drafted", drafts, drafted: 1, public_repo },
  messages: [{ from: "alfred", text: say, at }],
});
