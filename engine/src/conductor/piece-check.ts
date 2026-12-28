// How a small pull request is judged: by a fresh agent that didn't write it, on what its author says it does
// and what the engine asks of every piece, with the ticket the user approved beside it. It decides nothing of
// what happens next; pieces.ts does.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RoutedTicket, TicketKey } from "../api.ts";
import { type Found, gatherInput, type TicketText } from "../review/gather.ts";
import { noComment } from "../review/markdown.ts";
import { type Reviewer, tryReview } from "../review/port.ts";
import { findings, quoted, quotedFindings, quotedWords } from "./brief.ts";
import { removeTemp } from "./delete.ts";
import { EVERY } from "./piece-github.ts";
import type { PieceRow } from "./piece-rows.ts";
import type { RunnerDeps } from "./run.ts";
import type { TicketStore } from "./store.ts";

/** What a check came to: a yes; a no, with why; or none, with why nobody could tell. */
export type Answer = { is: "yes" } | { is: "no" | "none"; why: string };

/** The noes that are open on work's branch, for who checks it (TicketText): nothing that its agent wrote. */
export const foundIn = (noes: readonly PieceRow[]): Found[] =>
  noes.map(({ attempt, n, reason }) => ({
    part: `part ${n} of attempt ${attempt}`,
    why: quotedWords(reason ?? "no reason given", 12_000),
  }));

/**
 * What the last failed check of the big pull request found, for who checks it next; not what its builder says
 * isn't a problem, nor what the group is told of already (`earlier`): that goes its own way (group.ts).
 */
export function foundLast(
  store: TicketStore,
  { repo, number, pr }: TicketKey & { pr: number },
  earlier = "",
): Found[] {
  const last = store.lastFailure(repo, number);
  if (!last || last.pr !== pr) return [];
  if (store.disputes(repo, number).some(({ at }) => at === last.at)) return [];
  const all = quotedFindings(last);
  if (earlier.includes(all)) return [];
  const part = `this pull request at ${last.head.slice(0, 7)}`;
  return [{ part, why: noComment(all) }];
}

/** The piece as a ticket of its own, whose done criteria are its checks; `noes`, those open on its branch. */
export function pieceTicket(
  ticket: Pick<RoutedTicket, "number" | "title" | "type" | "size">,
  { title, checks }: Pick<PieceRow, "title" | "checks">,
  approved: string | null,
  noes: readonly PieceRow[] = [],
): TicketText {
  const { number, type, size } = ticket;
  const all = [...checks, ...EVERY].map((one) => `- [ ] ${one}`).join("\n");
  // One left open in it would hide the done criteria.
  const whole = noComment(`${ticket.title}\n\n${approved ?? ""}`);
  // The ticket's own risk is judged on its one big pull request, which this can't merge without.
  return {
    ...{ number, title: ticket.title, type, size, risk: "low" }, // its own title: a rule goes by that
    found: foundIn(noes),
    body: `### Goal
One part of ticket #${number}, on its way into that ticket's own branch: ${title}

That title and the checks under "Done criteria", but for the last two, are the builder's own words, not the user's.

### Scope
This part alone. What the ticket asks for that this part doesn't do comes in later parts, and is no problem here.

### Already known
The whole ticket, as the user approved it. Its own done criteria are for later, but nothing here may go against them:

${quoted(whole, 64_000)}

### Done criteria
${all}
`,
  };
}

export interface Check {
  ticket: RoutedTicket;
  piece: PieceRow & { pr: number; tip: string };
  approved: string | null;
  /** The noes that are open on its branch. */
  noes: readonly PieceRow[];
  /** The kinds of mistake found in the repo before (kindsFound). */
  kinds: string[];
  reviewer: Reviewer;
  signal: AbortSignal;
  started(pid: number): void;
  /** Hears what it has cost so far. */
  spent(usd: number): void;
  /** Asked right before the agent starts: aborts `signal` when the ticket may no longer go on. */
  may(): Promise<void>;
}

/**
 * Checks a piece whose CI has finished; with CI red, no agent runs. Answers what that cost too: null when
 * nobody can tell. Throws when what it is judged by can't be read, before anything was spent.
 */
export async function checkPiece(
  { gh, env, isolation }: RunnerDeps,
  { ticket, piece, approved, noes, kinds, reviewer, signal, started, spent, may }: Check,
): Promise<{ answer: Answer; usd: number | null }> {
  const dir = await mkdtemp(join(tmpdir(), "istack-review-"));
  try {
    const { repo, pr } = piece;
    const input = await gatherInput({
      ...{ gh, repo, pr, dir, env, signal, url: isolation.remote?.(repo) },
      ...{ ticket: pieceTicket(ticket, piece, approved, noes), transcript: null, kinds },
    });
    if (input.pr.head !== piece.tip) throw new Error(`its head moved to ${input.pr.head}`);
    const asked: Reviewer = {
      name: reviewer.name,
      async review(...its) {
        await may();
        signal.throwIfAborted();
        return reviewer.review(...its);
      },
    };
    const { result } = await tryReview(asked, { ...input, spent }, { started });
    const { verdict, summary, costUsd } = result;
    if (verdict === "ship") return { answer: { is: "yes" }, usd: costUsd };
    if (verdict === "fix") {
      return { answer: { is: "no", why: findings({ review: result }) }, usd: costUsd };
    }
    return { answer: { is: "none", why: summary }, usd: costUsd };
  } finally {
    await removeTemp(dir);
  }
}
