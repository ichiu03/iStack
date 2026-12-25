// How long the user looks at a ticket's page while it waits for their yes. The window says so to the
// engine, which puts it in the ledger once they have answered; nothing here is ever on show.
import type { BoardTicket, LookedAt, TicketKey } from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { selectedTicket } from "./core-order.ts";
import { waitsFor } from "./core-stand.ts";
import type { State } from "./core-state.ts";

/** Longer than this without touching the window, and the page was only left open. */
const LEFT_OPEN_MS = 2 * 60_000;
/** Longer than this between two looks at the clock, and the computer was asleep. */
const ASLEEP_MS = 10_000;

/** The page of a finished ticket that waits for the user's yes. */
export type WaitingPage = TicketKey & Pick<LookedAt, "pr" | "waits">;

/** One visit to it: from when it came before the user until it, or they, went. */
export interface Visit {
  page: WaitingPage;
  /** Up to when it is counted: the user's last touch of the window. */
  until: number;
  /** When the clock was last looked at. */
  seen: number;
  ms: number;
}

const samePage = (a: WaitingPage, b: WaitingPage) =>
  a.repo === b.repo && a.number === b.number && a.pr === b.pr && a.waits === b.waits;

/**
 * The visit at `now`, with the time up to the user's last touch counted. What comes after that touch
 * counts once they touch the window again, unless that took so long that the page was left open.
 */
export function lookOn(visit: Visit, touched: number, now: number): Visit {
  if (now - visit.seen > ASLEEP_MS) return { ...visit, until: now, seen: now };
  const more = touched - visit.until;
  if (more <= 0) return { ...visit, seen: now };
  return { ...visit, until: touched, seen: now, ms: visit.ms + (more > LEFT_OPEN_MS ? 0 : more) };
}

/** The page on show, when it is one to look at before a yes; null with a panel over it. */
export function waitingPage(state: State): WaitingPage | null {
  const ticket: BoardTicket | null = selectedTicket(state);
  if (!ticket || state.panel || state.status) return null;
  const waits = waitsFor(ticket, state);
  if (!waits || waits.pr === null || (waits.for !== "check" && waits.for !== "label")) return null;
  return { repo: ticket.repo, number: ticket.number, pr: waits.pr, waits: waits.for };
}

const newName = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

type Named = Visit & { name: string };

/** What the engine is to be told: a visit's ticket, and how long it is. */
interface Told {
  key: TicketKey;
  at: LookedAt;
}

const told = ({ name, ms, page: { repo, number, pr, waits } }: Named): Told => ({
  key: { repo, number },
  at: { visit: name, pr, waits, ms },
});

/** The engine won't have it, so there is no use in telling it again. */
const refused = (error: unknown) => /Engine answered 4\d\d/.test((error as Error).message);

export interface LookingDeps {
  state: State;
  bridge: Pick<IstackBridge, "looked" | "present">;
  /** Whether this repo is the one on show; it is when not said (frame.ts). */
  shown?(): boolean;
}

/** Its `tick` is called about once a second. */
export function lookingPart({ state, bridge, shown = () => true }: LookingDeps) {
  let visit: Named | null = null;
  /** What the engine hasn't been told yet, by the visit's name: as long as each is by now. */
  const untold = new Map<string, Told>();

  /** The visit going on, with what the user looked since the last tick. */
  function goOn(was: Named, now: number): Named {
    const on = { ...lookOn(was, state.touched, now), name: was.name };
    if (on.ms > was.ms) untold.set(on.name, told(on));
    return on;
  }

  /** `page` is what the user has before them; what they looked at until now counts either way. */
  function follow(page: WaitingPage | null, now: number): void {
    const on = visit && goOn(visit, now);
    if (!page) visit = null;
    else if (on && samePage(on.page, page)) visit = on;
    else visit = { page, until: now, seen: now, ms: 0, name: newName() };
  }

  /** Whether the engine has it now, or won't ever; when it can't be reached, it is told the next time. */
  const tell = ({ key, at }: Told): Promise<boolean> =>
    bridge.looked(key, at).then(() => true, refused);

  const onShow = () => (shown() ? waitingPage(state) : null);

  return {
    async tick(): Promise<void> {
      const page = onShow();
      const there = page !== null && (await bridge.present().catch(() => false));
      follow(there ? page : null, Date.now());
      for (const [name, one] of untold) {
        // It may have grown while the engine was told.
        if ((await tell(one)) && untold.get(name) === one) untold.delete(name);
      }
    },
  };
}
