// Alfred's half of the window: the bar and his panel, over the engine's Alfred routes. The core
// (core.ts) asks it for its part of the View and hands it the intents it owns.
import type {
  AlfredCancel,
  AlfredFile,
  AlfredRevise,
  AlfredSend,
  AlfredState,
  TicketKey,
} from "../../../engine/src/api.ts";
import {
  active,
  alfredView,
  barView,
  cancellable,
  canFile,
  canSend,
  DICTATE_HINT,
  ending,
  moved,
  type Now,
  type Pending,
  type Refusal,
  type Revising,
  reason,
  refusal,
  troubleWith,
  whatChanged,
} from "./alfred-view.ts";
import { type AlfredView, type BarView, IDS, type Intent } from "./view.ts";

/** What this part needs of `window.istack`. */
export interface AlfredBridge {
  alfred(): Promise<AlfredState>;
  alfredSend(send: AlfredSend): Promise<AlfredState>;
  alfredRevise(revise: AlfredRevise): Promise<AlfredState>;
  alfredFile(file: AlfredFile): Promise<AlfredState>;
  alfredCancel(cancel: AlfredCancel): Promise<AlfredState>;
  /** Starts the Mac's dictation in the focused field; false when it can't from here. */
  dictate(): Promise<boolean>;
}

export interface AlfredHost {
  bridge: AlfredBridge;
  /** Something of this part's changed: the core draws again. */
  changed(): void;
  /** Opens or closes Alfred's panel. */
  showPanel(open: boolean): void;
  /** Tickets were filed or changed: the core syncs, so they appear on their own. */
  filed(): void;
}

export interface AlfredPart {
  view(): { bar: BarView; alfred: AlfredView };
  /** Handles type, send, dictate, answer, file and cancelAlfred; false for any other intent. */
  handle(intent: Intent): boolean;
  /** The user pressed Send back on a stopped ticket: the bar now asks what to change in it. */
  revise(ticket: TicketKey, number: string): void;
  /** The core's poll: called every time it reads the board. */
  poll(): Promise<void>;
}

/**
 * Three rules keep a late answer from changing what is on screen: one write at a time, no read
 * while a write is out, and a read that began before a write is dropped. A write names the
 * request, question and version the user was last shown, so the engine refuses one that is stale.
 */
export function alfredPart(host: AlfredHost): AlfredPart {
  const { bridge } = host;
  const now: Now = {
    ...{ text: "", state: null, pending: null, cancelling: false, revising: null, next: null },
    ...{ trouble: null, away: null, hint: null },
  };
  /** What the user was last shown. */
  let seen: AlfredState | null = null;
  /** The bar's text from before it asked about a ticket that was sent back. */
  let aside = "";
  /** Counts the writes, so a read can tell that one began after it. */
  let writes = 0;
  let reading: Promise<void> | null = null;
  let dictating = false;
  /** The request whose tickets the core was last told of, and how many. */
  let told = { request: null as string | null, filed: 0, ended: false };

  /** Takes the engine's word for where he stands. */
  function accept(next: AlfredState): void {
    const before = now.state;
    now.state = next;
    now.away = null;
    if (moved(before, next)) now.trouble = null;
    tellFiled(next);
    if (!before && active(next)) host.showPanel(true); // a reopened window
  }

  /** Tells the core once of each lot of tickets filed, a failure part-way included. */
  function tellFiled({ request, phase, filed }: AlfredState): void {
    if (request !== told.request) told = { request, filed: 0, ended: false };
    if (phase === "filing") return;
    const ended = phase === "filed";
    if (filed.length <= told.filed && (!ended || told.ended)) return;
    told = { request, filed: filed.length, ended };
    host.filed();
  }

  /** Reads where he stands, unless a write overtakes it. */
  async function read(): Promise<void> {
    const began = writes;
    const before = JSON.stringify([now.state, now.away]);
    let take: () => void;
    try {
      const next = await bridge.alfred();
      take = () => acceptRead(next);
    } catch (error) {
      take = () => {
        now.away = reason(refusal(error));
      };
    }
    if (began !== writes) return;
    take();
    if (askNext() || JSON.stringify([now.state, now.away]) !== before) host.changed();
  }

  function acceptRead(next: AlfredState): void {
    const lost = active(now.state) && next.phase === "idle";
    accept(next);
    if (lost) now.trouble = LOST;
  }

  /** One write, unless one is out. True once the engine has accepted it. */
  async function write(kind: Pending, call: () => Promise<AlfredState>): Promise<boolean> {
    writes += 1;
    now.pending = kind;
    now.trouble = null;
    const saw = seen;
    host.changed();
    try {
      accept(await call());
      return true;
    } catch (error) {
      now.trouble = await explain(kind, refusal(error), saw);
      return false;
    } finally {
      now.pending = null;
    }
  }

  /** Why a write failed. After a 409, reads where he stands now and says what changed. */
  async function explain(kind: Pending, refused: Refusal, saw: AlfredState | null) {
    let why = reason(refused);
    if (refused.status === 409) {
      await reading; // it may have begun before the change
      await read();
      const changed = now.state && !now.away && whatChanged(saw, now.state);
      if (kind === "cancel" && now.state?.phase === "cancelled") return null;
      why = changed || why;
    }
    return troubleWith(kind, why, refused.status === null);
  }

  /** Sends the bar's text. */
  async function send(): Promise<void> {
    const typed = now.text;
    const { revising } = now;
    const message = { text: typed.trim(), ...about(seen) };
    const sent = await deliver(() =>
      revising
        ? bridge.alfredRevise({ ...revising.ticket, text: message.text })
        : bridge.alfredSend(message),
    );
    if (sent) now.text = rest(now.text, typed);
    if (sent && revising) stopRevising();
    await settle();
  }

  /** Sends one of the choices he offered; what is in the bar stays there. */
  async function answer(choice: string): Promise<void> {
    if (now.pending || now.revising || now.state?.phase !== "asking") return;
    if (!seen?.question?.choices.includes(choice)) return;
    const message = { text: choice, ...about(seen) };
    await deliver(() => bridge.alfredSend(message));
    await settle();
  }

  const deliver = (call: () => Promise<AlfredState>) => {
    host.showPanel(true);
    return write("send", call);
  };

  /** After a send: the Cancel pressed while it was on its way. */
  async function settle(): Promise<void> {
    if (now.cancelling) {
      now.cancelling = false;
      await cancel();
    }
    host.changed();
  }

  async function file(): Promise<void> {
    if (!canFile(now) || !seen?.request || !seen.version) return;
    const { request, version } = seen;
    await write("file", () => bridge.alfredFile({ request, version }));
    host.changed();
  }

  async function cancel(): Promise<void> {
    const { pending, state } = now;
    if (pending === "send") {
      now.cancelling = true; // a new request has no id to cancel until its answer comes
    } else if (pending === null && now.revising) {
      backOut();
    } else if (pending === null && state?.request && cancellable(state)) {
      const { request } = state;
      await write("cancel", () => bridge.alfredCancel({ request }));
    }
    host.changed();
  }

  /** Leaves the ticket that was sent back as it is. */
  function backOut(): void {
    now.text = "";
    now.trouble = null;
    stopRevising();
    if (now.state === null || now.state.phase === "idle") host.showPanel(false);
  }

  /** Asks what to change in a ticket, keeping what was in the bar for afterwards. */
  function startRevising(revising: Revising): void {
    if (!now.revising) aside = now.text;
    Object.assign(now, { revising, next: null, text: "", trouble: null });
    host.showPanel(true);
  }

  function stopRevising(): void {
    now.revising = null;
    now.text ||= aside;
    aside = "";
  }

  /** Asks about the ticket that waits, once Alfred is free and the user isn't typing to him. */
  function askNext(): boolean {
    if (!now.next || now.pending || active(now.state) || now.text.trim()) return false;
    startRevising({ ...now.next, after: ending(now.state) });
    return true;
  }

  async function dictate(): Promise<void> {
    if (dictating) return;
    dictating = true;
    focusBar();
    let started = false;
    try {
      started = await bridge.dictate();
    } catch {
      // Said by the hint.
    }
    dictating = false;
    now.hint = started ? null : DICTATE_HINT;
    host.changed();
  }

  function type(text: string): void {
    now.text = text;
    now.hint = null;
    host.changed();
  }

  function revise(revising: Revising): void {
    const { number } = revising.ticket;
    const asked = now.revising?.ticket.number === number;
    const underWay = active(now.state) && now.state?.revises?.number === number;
    const occupied = now.pending || active(now.state) || (now.revising && now.text.trim());
    if (!asked && !underWay) {
      if (occupied) now.next = revising;
      else startRevising(revising);
    }
    host.showPanel(true);
    host.changed();
  }

  /** Null for an intent that isn't this part's. */
  function handler(intent: Intent): (() => unknown) | null {
    switch (intent.do) {
      case "type":
        return () => type(intent.text);
      case "send":
        return () => canSend(now) && send();
      case "answer":
        return () => answer(intent.choice);
      case "file":
        return file;
      case "cancelAlfred":
        return cancel;
      case "dictate":
        return dictate;
      default:
        return null;
    }
  }

  return {
    view() {
      seen = now.state;
      return { bar: barView(now), alfred: alfredView(now) };
    },
    handle(intent) {
      const run = handler(intent);
      run?.();
      return run !== null;
    },
    revise: (ticket, number) => revise({ ticket, number }),
    async poll() {
      if (now.pending) return;
      reading ??= read().finally(() => {
        reading = null;
      });
      await reading;
    },
  };
}

/** The engine keeps a request only while it runs. */
const LOST = "Alfred lost this request when the engine restarted. Please ask again.";

/** What a send is about, from what the user was shown: a new request, an answer or a change. */
function about(seen: AlfredState | null): Omit<AlfredSend, "text"> {
  if (!seen?.request || !cancellable(seen)) return {};
  const { request, phase, question } = seen;
  return phase === "asking" && question ? { request, question: question.id } : { request };
}

/** What the user typed on after sending `sent`; "" if nothing. */
const rest = (text: string, sent: string) =>
  text.startsWith(sent) ? text.slice(sent.length).trimStart() : text;

/** Dictation types into the focused field, and pressing its button took the focus. */
function focusBar(): void {
  if (typeof document === "undefined") return;
  document.querySelector<HTMLElement>(`[data-testid="${IDS.input}"]`)?.focus();
}
