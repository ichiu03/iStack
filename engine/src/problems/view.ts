// The drafts made of what agents reported, as the window and the next call get them.
import type { AgentDraft, AgentDraftState, AgentDrafts } from "../api.ts";
import type { TicketStore } from "../conductor/store.ts";
import { facts, versionOf } from "./draft.ts";
import { OPEN, type Problem } from "./rows.ts";
import { isOpen } from "./same.ts";

/** How long one that was filed says what came of it. */
const FILED_MS = 5 * 60_000;

/** The agent's words on one problem; a title that only repeats its ticket's is left out. */
const saidOf = ({ n, said }: Problem) =>
  n === 0 ? said.body : [said.title, said.body].filter(Boolean).join("\n");

function shown(store: TicketStore, all: readonly Problem[], problem: Problem): AgentDraft {
  const { id, repo, number, n, draft, said, state, note, what, at } = problem;
  const from = store.ticket(repo, number)?.title ?? "";
  return {
    ...{ id, from: { number, title: from }, changes: n === 0 ? number : null, at, note },
    ...{ state: state as AgentDraftState, title: draft?.title ?? said.title },
    ...{ body: draft?.body ?? null, what: draft ? what : null, facts: facts(problem) },
    said: saidOf(problem),
    also: all
      .filter((one) => one.state === "same" && one.same === id)
      .map((one) => ({ number: one.number, said: saidOf(one) })),
    version: state === "ready" ? versionOf(problem) : null,
  };
}

/** Problems whose ticket is open already: said, as nobody but Alfred may have judged them the same. */
const already = (store: TicketStore, repo: string, all: readonly Problem[]) =>
  all.flatMap(({ state, same, said, number }) =>
    state === "same" && typeof same === "number" && isOpen(store, repo, same)
      ? [`"${said.title}", reported while on #${number}, is ticket #${same} already.`]
      : [],
  );

export function draftsView(store: TicketStore, repo: string, now: Date): AgentDrafts {
  const all = store.problems(repo);
  const recent = (problem: Problem) =>
    problem.state === "filed" && now.getTime() - Date.parse(problem.done ?? "") < FILED_MS;
  const drafts = all
    .filter((one) => OPEN.includes(one.state) || recent(one))
    .sort((a, b) => Number(a.n > 0) - Number(b.n > 0))
    .map((one) => shown(store, all, one));
  return { drafts, already: already(store, repo, all) };
}
