// Which problems are one: the same title, or the same words, as another run's or as a ticket that is open.
// What reads alike but isn't worded alike, Alfred says (`same_as`, draft.ts).
import type { TicketStore } from "../conductor/store.ts";
import type { Problem, ProblemState } from "./rows.ts";

/** Words as compared: case, marks and spacing say nothing. */
const words = (text: string) =>
  text
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu)
    ?.join(" ") ?? "";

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

export const isOpen = (store: TicketStore, repo: string, number: number) => {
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
  const title = words(said.title);
  const whole = words(`${said.title} ${said.body}`);
  const alike = (one: { title: string; body: string }) =>
    title ? words(one.title) === title : words(`${one.title} ${one.body}`) === whole;
  if (!whole) return null;
  const twin = earlier(all, problem).find(
    (one) => alike(one.said) || (one.draft && alike(one.draft)),
  );
  if (twin) return twin.id;
  // By its ticket too: Alfred, or the user, may have given that another title.
  const filed = all.find(
    (one) =>
      one.id !== problem.id &&
      one.filed !== null &&
      one.n > 0 &&
      alike(one.said) &&
      isOpen(store, repo, one.filed),
  );
  if (filed) return filed.filed;
  const ticket = store
    .tickets()
    .find(
      (one) => one.repo === repo && isOpen(store, repo, one.number) && words(one.title) === title,
    );
  return title && ticket ? ticket.number : null;
}
