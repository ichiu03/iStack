// The proof the user wants to see, as their ticket says it (`### Proof wanted`), in the worker's brief.
import { saidUnder } from "../review/markdown.ts";

/** What the brief says of it; "" for a ticket that doesn't say, as those from before 2026-12-24. */
export const proofRule = (ticket: string): string =>
  saidUnder(ticket, "Proof wanted") === null
    ? ""
    : `- The ticket says what proof the user wants to see, under "Proof wanted". Hand in that kind: show it in
  the PR's "Done criteria and proof", or name its file there. A passing test doesn't stand in for it. Only
  when no agent could make it (it takes the user's own recording, their phone, a paid service), hand in the
  closest you can, and say there what that is and why: your work then waits for the user.
`;
