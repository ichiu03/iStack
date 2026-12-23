// What is kept over a restart of what the user typed to Alfred and didn't send (../unsent.ts): plain
// text, or, when there is more to know about it, that text in pieces with what to settle.
import type { Sent, Stopped } from "./alfred-view.ts";
import { join, type Piece } from "./bar-words.ts";

export interface Kept {
  /** Everything not sent. */
  pieces: Piece[];
  /** The messages whose answer hasn't come: Alfred may have them. */
  sent: Sent[];
  /** The cancel whose answer hasn't come: its words are to be given back if he took it. */
  stopped: Stopped | null;
}

/** Tells it from words the user typed. */
const MARK = "istack-unsent-words";

/** A message names its pieces by their place in the list. */
type Filed = Omit<Kept, "sent"> & {
  is: typeof MARK;
  sent: (Omit<Sent, "pieces"> & { pieces: number[] })[];
};

/** As the file holds it; `ticket` is the one whose change goes on over a restart. */
export function pack({ pieces, sent, stopped }: Kept, ticket: number | null): string {
  const places = sent
    .map((one) => ({ ...one, pieces: one.pieces.map((went) => pieces.indexOf(went)) }))
    .map((one) => ({ ...one, pieces: one.pieces.filter((at) => at >= 0) }))
    .filter((one) => one.pieces.length > 0);
  const text = join(pieces);
  const forTicket = ticket !== null && pieces.some((one) => one.for === ticket);
  if (!(places.length || stopped || forTicket || filed(text))) return text;
  return JSON.stringify({ is: MARK, pieces, sent: places, stopped } satisfies Filed);
}

export function unpack(kept: string): Kept {
  const { pieces, sent, stopped } = filed(kept) ?? {
    ...{ pieces: kept.trim() ? [{ for: null, text: kept, gap: " " }] : [], sent: [] },
    stopped: null,
  };
  const named = (at: number) => pieces[at] ?? [];
  return {
    pieces,
    sent: sent.map((one) => ({ ...one, pieces: one.pieces.flatMap(named) })),
    stopped,
  };
}

function filed(text: string): Filed | null {
  try {
    const kept = JSON.parse(text) as Filed | null;
    return kept?.is === MARK ? kept : null;
  } catch {
    return null;
  }
}
