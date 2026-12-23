// The words typed to Alfred and not sent: those in the bar, and those set aside so that Enter can't
// send them into the ticket being changed. Only moved from one to the other, never dropped.

/** Words typed in one go. One that was sent is known by the object itself, wherever it has gone. */
export interface Piece {
  /** The number of the ticket whose change they were typed for; null for a new request. */
  for: number | null;
  text: string;
  /** What stands between them and the words before them. */
  gap: string;
}

const filled = (text: string) => text.trim() !== "";

/** What they read as, one after the other. */
export const join = (pieces: Piece[]) =>
  pieces.reduce((all, { gap, text }) => {
    if (!all) return text;
    return /\s$/.test(all) ? all + text : all + gap + text;
  }, "");

/** `last`, the same object unless its last word is changed, and the words typed after it. */
function typedOn(last: Piece, more: string, typedFor: number | null): Piece[] {
  const end = last.text.trimEnd();
  if (/^\S/.test(more)) return [{ ...last, for: typedFor, text: end + more }];
  const typed = more.trimStart();
  last.text = typed ? end : end + more;
  return typed ? [last, { for: typedFor, text: typed, gap: more.slice(0, -typed.length) }] : [last];
}

/** The bar's words over `bar`, whose `text` is what its field holds. */
export function barWords(bar: { text: string }) {
  let aside: Piece[] = [];
  /** The ticket whose change the bar's words are kept to; null for none. */
  let to: number | null = null;
  /** The ticket what is typed now is for. */
  let typedFor: number | null = null;
  /** What the bar's text was put together from, for as long as it still begins with that. */
  let made: Piece[] = [];

  function put(pieces: Piece[]): void {
    made = pieces;
    bar.text = join(pieces);
  }

  /** The bar's text in pieces: what is typed on is one of its own, unless it changes the last word. */
  function pieces(): Piece[] {
    const { text } = bar;
    const last = made.at(-1);
    const before = join(made).trimEnd();
    if (!filled(text)) return [];
    if (!last || !text.startsWith(before)) return [{ for: typedFor, text, gap: " " }];
    return [...made.slice(0, -1), ...typedOn(last, text.slice(before.length), typedFor)];
  }

  /** Everything not sent: what is set aside, then what is in the bar. */
  const all = () => [...aside, ...pieces()];

  return {
    all,
    /**
     * From now on the bar keeps to the change to `ticket`: only words typed for it stay there. With
     * none, all are there, but what is set aside stays so when a ticket is `soon` asked about. What
     * is typed next is for the ticket the bar `names`.
     */
    goTo(ticket: number | null, names: number | null, soon: boolean): void {
      const back = ticket === null && !soon && aside.length > 0;
      if (ticket === to && names === typedFor && !back) return;
      const words = all();
      const stays = (one: Piece) => (ticket === null ? !soon : one.for === ticket);
      to = ticket;
      typedFor = names;
      aside = words.filter((one) => !stays(one));
      put(words.filter(stays));
    },
    /** Empties the bar for a question, about `ticket` if given: no words until now are for that. */
    setAside(ticket: number | null): void {
      aside = all();
      for (const one of aside) if (one.for === ticket) one.for = null;
      put([]);
    },
    /** The bar's text is being sent: these pieces of it, whatever is typed on. */
    sending(): Piece[] {
      made = pieces();
      return made;
    },
    /** They have arrived: they leave the bar, or what was set aside from it since. */
    sent(arrived: Piece[]): void {
      const left = (one: Piece) => !arrived.includes(one);
      const inBar = pieces();
      aside = aside.filter(left);
      put(inBar.filter(left));
    },
    /** Words typed for `ticket` come back: above what is in the bar, or set aside. */
    giveBack(text: string, ticket: number | null, toBar: boolean): void {
      const back: Piece = { for: ticket, text, gap: " " };
      if (!toBar) {
        aside = [back, ...aside];
        return;
      }
      const [first, ...others] = pieces();
      put(first ? [back, Object.assign(first, { gap: "\n" }), ...others] : [back]);
    },
    /** Puts back what was kept, before anything typed since. */
    restore(kept: Piece[]): void {
      const here = (one: Piece) => to === null || one.for === to;
      const inBar = pieces();
      aside = [...kept.filter((one) => !here(one)), ...aside];
      put([...kept.filter(here), ...inBar]);
    },
  };
}
