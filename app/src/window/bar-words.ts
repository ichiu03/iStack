// The words typed to Alfred and not sent: those in the bar, and those set aside because the bar's
// words go to a ticket they weren't typed for. Only moved from one to the other, never dropped.

/** Words, and the number of the ticket they were typed for; null for a new request. */
interface Piece {
  for: number | null;
  text: string;
}

/** Where they are kept: between what is set aside, a ticket's number and the words typed for it. */
const APART = "\u001f";

const filled = (text: string) => text.trim() !== "";
const join = (pieces: Piece[]) => pieces.map((one) => one.text).join(" ");

/** The bar's words over `bar`, whose `text` is what its field holds. */
export function barWords(bar: { text: string }) {
  let aside: Piece[] = [];
  /** The ticket the bar's words go to; null for a new request. */
  let to: number | null = null;
  /** What the bar's text was put together from, for as long as it still begins with that. */
  let made: Piece[] = [];

  function put(pieces: Piece[]): void {
    made = pieces;
    bar.text = join(pieces);
  }

  /** The bar's text in pieces; what the user typed on makes the last one theirs for `to`. */
  function pieces(): Piece[] {
    if (!filled(bar.text)) return [];
    const last = made.at(-1);
    const more = bar.text.slice(join(made).length);
    if (!last || !bar.text.startsWith(join(made))) return [{ for: to, text: bar.text }];
    return more ? [...made.slice(0, -1), { for: to, text: last.text + more }] : made;
  }

  /** Everything not sent: what is set aside, then what is in the bar. */
  const all = () => [...aside, ...pieces()];

  return {
    /**
     * The bar's words go to `ticket` from now on. Only those typed for it are in the bar then; for a
     * new request all are, but what is set aside stays so when a ticket is `soon` asked about.
     */
    goTo(ticket: number | null, soon: boolean): void {
      const back = ticket === null && !soon && aside.length > 0;
      if (ticket === to && !back) return;
      const words = all();
      const stays = (one: Piece) => (ticket === null ? !soon : one.for === ticket);
      to = ticket;
      aside = words.filter((one) => !stays(one));
      put(words.filter(stays));
    },
    /** Empties the bar for the question that comes next. */
    setAside(): void {
      aside = all();
      put([]);
    },
    /** The bar's text is being sent: one piece from now on. The answer says whom it goes to. */
    sending(): number | null {
      made = [];
      return to;
    },
    /** `typed`, sent to `sentTo`, has arrived: it leaves the bar, or what was set aside from it since. */
    sent(typed: string, sentTo: number | null): void {
      const inBar = pieces();
      const cuts = (one: Piece) => one.for === sentTo && rest(one.text, typed) !== one.text;
      // With more typed on after its question was left, it is no longer that ticket's.
      const gone = [...aside, ...inBar].find(cuts) ?? (to === null ? inBar.at(-1) : null);
      const without = (from: Piece[]) =>
        from
          .map((one) => (one === gone ? { ...one, text: rest(one.text, typed) } : one))
          .filter((one) => filled(one.text));
      aside = without(aside);
      put(without(inBar));
    },
    /** Words typed for `ticket` come back: above what is in the bar, or set aside. */
    giveBack(text: string, ticket: number | null, toBar: boolean): void {
      if (toBar) bar.text = [text, bar.text].filter(filled).join("\n");
      else aside = [{ for: ticket, text }, ...aside];
    },
    /** To keep over a restart; while a ticket is `changing`, with which words are for it. */
    toKeep(changing: boolean): string {
      if (!changing || !filled(bar.text)) return join(all());
      return [join(aside), to, bar.text].join(APART);
    },
    /** Puts back what was kept, before anything typed since. */
    restore(kept: string): void {
      const [before = "", ticket, ...since] = kept.split(APART);
      const back = [
        { for: null, text: before },
        { for: Number(ticket), text: since.join(" ") },
      ].filter((one) => filled(one.text));
      const here = (one: Piece) => to === null || one.for === to;
      const inBar = pieces();
      aside = [...back.filter((one) => !here(one)), ...aside];
      put([...back.filter(here), ...inBar]);
    },
  };
}

/** What the user typed on after sending `sent`, "" if nothing; all of it if they changed that. */
function rest(text: string, sent: string): string {
  const more = text.slice(sent.trimEnd().length);
  return text.startsWith(sent.trimEnd()) && !/^\S/.test(more) ? more.trimStart() : text;
}
