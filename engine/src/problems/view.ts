// The drafts made of what agents reported, as the window and the next call get them.
import type { AgentDraft, AgentDraftState, AgentDrafts } from "../api.ts";
import type { TicketStore } from "../conductor/store.ts";
import { facts, versionOf } from "./draft.ts";
import { OPEN, type Problem } from "./rows.ts";

/** How long one that was filed says what came of it. */
const FILED_MS = 5 * 60_000;

/** The agent's words on one problem; a title that only repeats its ticket's is left out. */
const saidOf = ({ n, said }: Problem) =>
  n === 0 ? said.body : [said.title, said.body].filter(Boolean).join("\n");

/** Which ticket covers it, for the user to judge: only Alfred may have. */
function coveredBy(store: TicketStore, { repo, same }: Problem): string {
  const title = store.ticket(repo, Number(same))?.title;
  const ticket = title ? `Ticket #${same}, "${title}",` : `Ticket #${same}`;
  return `${ticket} covers this already, so there is no draft of it. If it doesn't, tell Alfred.`;
}

function shown(store: TicketStore, all: readonly Problem[], problem: Problem): AgentDraft {
  const { id, repo, number, n, draft, said, what, at } = problem;
  const from = store.ticket(repo, number)?.title ?? "";
  const known = isKnown(problem);
  const state = known ? "known" : (problem.state as AgentDraftState);
  const note = known ? coveredBy(store, problem) : problem.note;
  return {
    ...{ id, from: { number, title: from }, changes: n === 0 ? number : null, at, note, state },
    ...{ title: draft?.title ?? said.title, body: draft?.body ?? null },
    ...{ what: draft ? what : null, facts: facts(problem) },
    said: saidOf(problem),
    also: all
      .filter((one) => one.state === "same" && one.same === id)
      .map((one) => ({ number: one.number, said: saidOf(one) })),
    version: state === "ready" ? versionOf(problem) : null,
  };
}

/** Whether Alfred found that an open ticket covers it, and the user has yet to see that he did. */
const isKnown = ({ state, same, seen }: Problem) =>
  state === "same" && typeof same === "number" && !seen;

export function draftsView(store: TicketStore, repo: string, now: Date): AgentDrafts {
  const all = store.problems(repo);
  const recent = (problem: Problem) =>
    problem.state === "filed" && now.getTime() - Date.parse(problem.done ?? "") < FILED_MS;
  const drafts = all
    .filter((one) => OPEN.includes(one.state) || recent(one) || isKnown(one))
    .sort((a, b) => Number(a.n > 0) - Number(b.n > 0))
    .map((one) => shown(store, all, one));
  return { drafts };
}
