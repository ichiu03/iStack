// Which problems are one without asking Alfred: those another run reported in the very same words, title
// and text. Of any other he says it (`same_as`, draft.ts), as two problems may well have one title.
import { isLeftOut } from "../conductor/handed-in.ts";
import type { TicketStore } from "../conductor/store.ts";
import type { Problem, ProblemState } from "./rows.ts";

const words = (text: string) => text.replace(/\s+/g, " ").trim();

/** States of a problem that another can be the same as; one filed counts by its ticket, while that is open. */
const COUNTS: readonly ProblemState[] = ["waiting", "writing", "ready", "raw", "filing", "dropped"];

/** The problems an earlier run reported that `problem` could repeat; never what is wrong with a ticket. */
export const earlier = (all: readonly Problem[], problem: Problem): Problem[] =>
  all
    .slice(
      0,
      all.findIndex(({ id }) => id === problem.id),
    )
    .filter(({ n, state }) => n > 0 && COUNTS.includes(state));

const isOpen = (store: TicketStore, repo: string, number: number) => {
  const github = store.ticket(repo, number)?.github;
  return github !== undefined && github !== "closed" && github !== "gone";
};

/** What a problem is plainly the same as: an open ticket's number, or an earlier problem's id. */
export function sameAs(
  store: TicketStore,
  all: readonly Problem[],
  problem: Problem,
): number | string | null {
  const { repo, said } = problem;
  // What was left out of two texts may have been anything.
  if (isLeftOut(said.title) || isLeftOut(said.body) || !words(said.title + said.body)) return null;
  const alike = ({ said: one }: Problem) =>
    words(one.title) === words(said.title) && words(one.body) === words(said.body);
  const twin = earlier(all, problem).find(alike);
  if (twin) return twin.id;
  const filed = all.find(
    (one) =>
      one.id !== problem.id &&
      one.filed !== null &&
      one.n > 0 &&
      alike(one) &&
      isOpen(store, repo, one.filed),
  );
  return filed?.filed ?? null;
}
