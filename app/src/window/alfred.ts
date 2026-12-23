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
  heard,
  moved,
  type Now,
  type Pending,
  type Refusal,
  type Revising,
  reason,
  refusal,
  replaced,
  type Sent,
  troubleWith,
  whatChanged,
  wordsGoTo,
} from "./alfred-view.ts";
import { barWords } from "./bar-words.ts";
import { type AlfredView, type BarView, IDS, type Intent } from "./view.ts";

/** What this part needs of `window.istack`. */
export interface AlfredBridge {
  alfred(): Promise<AlfredState>;
  alfredSend(send: AlfredSend): Promise<AlfredState>;
  alfredRevise(revise: AlfredRevise): Promise<AlfredState>;
  alfredFile(file: AlfredFile): Promise<AlfredState>;
  alfredCancel(cancel: AlfredCancel): Promise<AlfredState>;
  /**
   * Asks the Mac to dictate into the focused field; false when it can't from here. True is no
   * promise that it started: the Mac doesn't say.
   */
  dictate(): Promise<boolean>;
}

export interface AlfredHost {
  bridge: AlfredBridge;
  /** Something of this part's changed: the core draws again. */
  changed(): void;
  /** Opens or closes Alfred's panel; one that waits under another panel goes too. */
  showPanel(open: boolean): void;
  /**
   * Tickets were filed or changed: the core syncs, so they appear on their own. `first` is the first
   * of the new ones once he is done: the core leaves the chat for it. Null for any other.
   */
  filed(first: number | null): void;
  /** Nothing came of sending this ticket back: the core puts it back as it was. */
  putBack?(ticket: TicketKey): void;
  /** The words not sent yet have changed: the core keeps them for the next time the app opens. */
  keepUnsent?(text: string): void;
}

export interface AlfredPart {
  view(): { bar: BarView; alfred: AlfredView };
  /** Handles type, send, dictate, answer, file, cancelAlfred and leaveChange; false for any other. */
  handle(intent: Intent): boolean;
  /**
   * The user pressed Send back on a ticket: the bar asks what to change in it, once he is free.
   * True when what is typed now is about that ticket.
   */
  revise(ticket: TicketKey, number: string): boolean;
  /** The ticket is no longer sent back: whatever he asks or would change about it is dropped. */
  leave(ticket: TicketKey): void;
  /** The ticket he asks about now, for what to change in it; null when he doesn't. */
  asks(): TicketKey | null;
  /** The chat holds only a request that is filed or cancelled, and no question comes next. */
  over(): boolean;
  /**
   * The user turned away from that question: it ends, and what they typed stays in the bar. With
   * `undo`, the ticket goes back to how it was, too.
   */
  leaveQuestion(undo: boolean): void;
  /** Puts back the words that weren't sent when the app last ran. */
  restore(unsent: string): void;
  /** The core's poll: called every time it reads the board. */
  poll(): Promise<void>;
}

/**
 * Three rules keep a late answer from changing what is on screen: one write at a time, no read
 * while a write is out, and a read that began before a write is dropped. A write names the
 * request, question and version the user was last shown, so the engine refuses one that is stale.
 */
export function alfredPart(window: AlfredHost): AlfredPart {
  const { bridge } = window;
  let held = false;
  const host: AlfredHost = {
    ...window,
    changed() {
      words.goTo(wordsGoTo(now), !active(now.state) && asksSoon());
      window.changed();
      const speaking = Boolean(now.state?.speaking);
      if (speaking || held) holdReading(speaking);
      held = speaking;
    },
  };
  const now: Now = {
    ...{ text: "", state: null, pending: null, cancelling: false, revising: null, next: null },
    ...{ trouble: null, away: null, hint: null, unread: false, news: false },
  };
  const words = barWords(now);
  /** What the user was last shown. */
  let seen: AlfredState | null = null;
  /** The choices pressed in answer: the engine's messages have them as the user's own words. */
  const chosen = new Set<string>();
  /** A message whose answer never came: the engine may have taken it. */
  let lost: Sent | null = null;
  /** The request on screen when Cancel was pressed while a send was on its way. */
  let toCancel: string | null = null;
  /** A second press of Cancel, meant for the change it stopped, must not drop the drafts too. */
  let keptUntil = 0;
  let unreadFor: ReturnType<typeof setTimeout> | undefined;
  let newsFor: ReturnType<typeof setTimeout> | undefined;
  /** The words not sent yet, as last given to be kept. */
  let kept = "";
  /** Counts the writes, so a read can tell that one began after it. */
  let writes = 0;
  let reading: Promise<void> | null = null;
  let dictating = false;
  /** Runs out, and the hint shows, when no words have come since the microphone was pressed. */
  let unheard: ReturnType<typeof setTimeout> | undefined;
  /** The request whose tickets the core was last told of, and how many. */
  let told = { request: null as string | null, filed: 0, ended: false };

  /** Takes the engine's word for where he stands. */
  function accept(next: AlfredState): void {
    const before = now.state;
    now.state = next;
    now.away = null;
    if (moved(before, next)) now.trouble = null;
    if (lost && heard(next, lost)) took(lost);
    if (active(next)) underWay(before, next);
    else if (!before) foundEnded(next);
    tellFiled(next);
  }

  /** Shows a request under way: this one's, a reopened window's, or one whose answer was lost. */
  function underWay(before: AlfredState | null, next: AlfredState): void {
    if (now.revising) giveWay(now.revising, next);
    if (next.request !== before?.request) host.showPanel(true);
  }

  /** A request that ended before this window opened. */
  function foundEnded(next: AlfredState): void {
    told = toldOf(next);
    // The next words carry on with one that failed, so what it was about must be in sight.
    if (next.phase === "failed") host.showPanel(true);
  }

  /** The engine has the message: its words are no longer unsent, and its question is answered. */
  function took({ typed, to, revising }: Sent): void {
    lost = null;
    words.sent(typed, to);
    if (now.revising?.ticket.number === revising?.ticket.number) now.revising = null;
  }

  /** A request under way is shown before any question about a ticket, which then waits its turn. */
  function giveWay(revising: Revising, next: AlfredState): void {
    if (next.revises?.number !== revising.ticket.number) now.next = revising;
    now.revising = null;
  }

  /** Tells the core once of each lot of tickets filed, a failure part-way included. */
  function tellFiled(state: AlfredState): void {
    const { request, phase } = state;
    if (request !== told.request) told = { request, filed: 0, ended: false };
    if (phase === "filing") return;
    const all = toldOf(state);
    if (all.filed <= told.filed && (!all.ended || told.ended)) return;
    told = all;
    const first = firstNew(state);
    if (first !== null) sayEnded();
    host.filed(first);
  }

  /** The bar says for a while how the request ended, as the chat that says it closes. */
  function sayEnded(): void {
    now.news = true;
    clearTimeout(newsFor);
    newsFor = setTimeout(() => {
      now.news = false;
      host.changed();
    }, NEWS_MS);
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
    const dropped = active(now.state) && next.phase === "idle";
    accept(next);
    if (dropped) now.trouble = DROPPED;
  }

  /** One write, unless one is out. True once the engine has accepted it. */
  async function write(kind: Pending, call: () => Promise<AlfredState>): Promise<boolean> {
    writes += 1;
    now.pending = kind;
    now.trouble = null;
    now.news = false;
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
    clearTimeout(unheard);
    now.hint = null;
    const { text: typed, revising, state: before } = now;
    const message: Sent = { typed, to: words.sending(), revising, before };
    const again = lost?.typed === message.typed;
    const sent = await deliver(() => post(message));
    if (again && !lost) now.trouble = null; // refused, as it had arrived the first time
    await settle(sent);
  }

  async function post(message: Sent): Promise<AlfredState> {
    const { typed, revising } = message;
    const text = typed.trim();
    try {
      const next = await (revising
        ? bridge.alfredRevise({ ...revising.ticket, text })
        : bridge.alfredSend({ text, ...about(seen) }));
      took(message);
      return next;
    } catch (error) {
      if (refusal(error).status === null) lost = message;
      throw error;
    }
  }

  /** Sends one of the choices he offered; what is in the bar stays there. */
  async function answer(choice: string): Promise<void> {
    if (now.pending || now.revising || now.state?.phase !== "asking") return;
    if (!seen?.question?.choices.includes(choice)) return;
    const message = { text: choice, ...about(seen) };
    chosen.add(choice);
    await settle(await deliver(() => bridge.alfredSend(message)));
  }

  const deliver = (call: () => Promise<AlfredState>) => {
    host.showPanel(true);
    return write("send", call);
  };

  /** After a send: the Cancel pressed while it was on its way, unless it is about another request. */
  async function settle(sent: boolean): Promise<void> {
    if (now.cancelling) {
      now.cancelling = false;
      if (sent || (now.state?.request ?? null) === toCancel) await stop(now.state);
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
    if (now.pending === "send") {
      now.cancelling = true; // a new request has no id to cancel until its answer comes
      toCancel = seen?.request ?? null;
    } else if (now.pending === null && Date.now() >= keptUntil) {
      await stop(seen);
    }
    host.changed();
  }

  /** Leaves the question about a ticket, else cancels the request `state` is about. */
  async function stop(state: AlfredState | null): Promise<void> {
    if (now.revising) return backOut();
    if (!state?.request || !cancellable(state)) return;
    const { request, phase, drafts } = state;
    const changing = phase === "thinking" && drafts.length > 0 && { changing: true };
    if (!(await write("cancel", () => bridge.alfredCancel({ request, ...changing })))) return;
    if (changing) keptUntil = Date.now() + UNREAD_MS;
    gaveUp(state);
    dropped(state);
  }

  /**
   * After a cancel the words go back, and the chat closes, as A and S do nothing under it; not while it
   * says what is on GitHub already, or his next question is about to take its place.
   */
  function gaveUp(was: AlfredState): void {
    giveBack(was);
    if (now.state?.phase !== "cancelled" || onGitHub(now.state) || asksSoon()) return;
    sayEnded();
    host.showPanel(false);
  }

  /** He asks about the ticket that waits as soon as he is free. */
  const asksSoon = () => now.next !== null && !now.text.trim();

  const over = () =>
    (now.state?.phase === "filed" || now.state?.phase === "cancelled") &&
    !(now.pending || now.revising || now.trouble || asksSoon());

  /**
   * The words the user typed for what they cancelled go back in the bar, above what is there; not
   * those of a request that is filed in part, which would ask for that part again.
   */
  function giveBack(was: AlfredState): void {
    if (now.state?.phase === "cancelled" && now.state.filed.length) return;
    const typed = cutFrom(was, now.state)
      .filter((one) => one.from === "user" && !chosen.has(one.text))
      .map((one) => one.text);
    if (!typed.length) return;
    // A question about a ticket has the bar, or needs it first; what is set aside comes back after it.
    const toBar = !now.revising && (active(now.state) || !asksSoon());
    words.giveBack(typed.join("\n"), was.revises?.number ?? null, toBar);
  }

  /** The user cancelled this request; a ticket it was to change, and didn't, goes back as it was. */
  function dropped({ revises }: AlfredState): void {
    if (revises && now.state?.phase === "cancelled" && !onGitHub(now.state))
      host.putBack?.(revises);
  }

  /**
   * Cancels the request under way, and gives its words back: the first time only a change to its
   * drafts, if he is at one. Nothing for a request that has ended: its words are given back already.
   */
  async function drop(): Promise<void> {
    const was = now.state;
    if (!was || !cancellable(was)) return;
    for (let left = 2; left > 0 && now.state?.request && cancellable(now.state); left--) {
      const { request } = now.state;
      if (!(await write("cancel", () => bridge.alfredCancel({ request })))) break;
    }
    gaveUp(was);
    host.changed();
  }

  /**
   * Leaves the ticket that was sent back. The user's words stay in the bar, but make room for the
   * question that comes next unless he refused them.
   */
  function backOut(): void {
    if (!now.trouble && now.next) words.setAside();
    leaveAsWas();
  }

  /** Drops the question, and Send back with it, unless he may have the change already. */
  function leaveAsWas(): void {
    const ticket = now.revising?.ticket;
    dropQuestion();
    if (ticket && lost?.revising?.ticket.number !== ticket.number) host.putBack?.(ticket);
  }

  /** Stops asking about a ticket, and closes the panel unless a request that can go on is in it. */
  function dropQuestion(): void {
    now.trouble = null;
    now.revising = null;
    if (!cancellable(now.state)) host.showPanel(false);
  }

  /** Ends the question about a ticket, unless its answer is on its way. */
  function leaveQuestion(undo: boolean): void {
    if (!now.revising || now.pending) return;
    if (undo) leaveAsWas();
    else dropQuestion();
    host.changed();
  }

  /** Leaves the ticket the chip names: the question about it, or his request for it. */
  async function leaveChange(): Promise<void> {
    if (now.pending) return cancel();
    if (now.revising) return leaveQuestion(true);
    const was = now.state;
    if (!was?.revises) return;
    await drop();
    dropped(was);
    host.changed();
  }

  function leave({ number }: TicketKey): void {
    if (now.next?.ticket.number === number) now.next = null;
    if (now.revising?.ticket.number === number) dropQuestion();
    // His change to it would be refused, and after a failure so would anything else typed next.
    if (!now.pending && now.state?.revises?.number === number) drop();
    host.changed();
  }

  /** Asks what to change in a ticket. */
  function startRevising(revising: Revising): void {
    Object.assign(now, { revising, next: null, trouble: null });
    host.showPanel(true);
  }

  function keepWords(): void {
    // A question isn't asked again after a restart, but a change Alfred is at goes on.
    const unsent = words.toKeep(!now.revising && wordsGoTo(now) !== null);
    if (unsent === kept) return;
    kept = unsent;
    host.keepUnsent?.(kept);
  }

  /** Asks about the ticket that waits, once Alfred is free and the user isn't typing to him. */
  function askNext(): boolean {
    if (!now.next || now.pending || active(now.state) || now.text.trim()) return false;
    startRevising({ ...now.next, after: ending(now.state) });
    return true;
  }

  /** Holds File it back: a second press, meant for the drafts before these, must not file them. */
  function holdFile(): void {
    now.unread = true;
    clearTimeout(unreadFor);
    unreadFor = setTimeout(() => {
      now.unread = false;
      host.changed();
    }, UNREAD_MS);
  }

  async function dictate(): Promise<void> {
    if (dictating) return;
    dictating = true;
    focusBar();
    clearTimeout(unheard);
    now.hint = null;
    const before = now.text;
    const asked = await drawn()
      .then((ready) => ready && bridge.dictate())
      .catch(() => false);
    dictating = false;
    // Words that come before the Mac's answer show it started.
    if (!asked) showHint();
    else if (now.text === before) unheard = setTimeout(showHint, UNHEARD_MS);
    host.changed();
  }

  function showHint(): void {
    now.hint = DICTATE_HINT;
    host.changed();
  }

  function type(text: string): void {
    now.text = text;
    now.hint = null;
    clearTimeout(unheard);
    host.changed();
  }

  function revise(revising: Revising): boolean {
    const { number } = revising.ticket;
    const changing = active(now.state) && now.state?.revises?.number === number;
    const about = () => changing || now.revising?.ticket.number === number;
    const occupied = now.pending || active(now.state) || (now.revising && now.text.trim());
    if (!about()) {
      if (occupied) now.next = revising;
      else startRevising(revising);
    }
    host.showPanel(true);
    host.changed();
    return about();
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
      case "leaveChange":
        return leaveChange;
      case "dictate":
        return dictate;
      default:
        return null;
    }
  }

  return {
    view() {
      if (replaced(seen, now.state)) holdFile();
      seen = now.state;
      keepWords();
      return { bar: barView(now), alfred: alfredView(now) };
    },
    handle(intent) {
      if (intent.do === "ticket") now.news = false; // it would lie over what they now look at
      const run = handler(intent);
      run?.();
      if (THEN_TYPE.includes(intent.do)) focusBar();
      return run !== null;
    },
    revise: (ticket, number) => revise({ ticket, number }),
    leave,
    asks: () => now.revising?.ticket ?? null,
    over,
    leaveQuestion,
    restore(unsent) {
      words.restore(unsent);
      host.changed();
    },
    async poll() {
      if (now.pending) return;
      reading ??= read().finally(() => {
        reading = null;
      });
      await reading;
    },
  };
}

/** Their buttons often go once pressed, and the next key would press another: the caret goes back. */
const THEN_TYPE: Intent["do"][] = ["send", "answer", "file", "cancelAlfred", "leaveChange"];

/** How long the bar says how a request ended. */
const NEWS_MS = 10_000;

/** How long File it waits when other drafts took the place of the ones on screen. */
const UNREAD_MS = 1000;

/** How long after the microphone is pressed, with no words yet, the hint shows. */
const UNHEARD_MS = 3500;

/** A window that draws nothing for this long after the microphone is pressed is out of sight. */
const NO_FRAMES_MS = 1000;

/** The engine keeps a request only while it runs. */
const DROPPED = "Alfred lost this request when the engine restarted. Please ask again.";

/** What a send is about, from what the user was shown: a new request, or more on the current one. */
function about(seen: AlfredState | null): Omit<AlfredSend, "text"> {
  if (!seen?.request || !cancellable(seen)) return {};
  const { request, phase, question } = seen;
  return phase === "asking" && question ? { request, question: question.id } : { request };
}

/** What the core has been told once it knows of everything filed in `state`. */
const toldOf = ({ request, phase, filed }: AlfredState) => ({
  ...{ request, filed: filed.length, ended: phase === "filed" },
});

/**
 * While he is still writing, a screen reader waits for the end instead of reading each piece out.
 * Set in the same turn as the redraw, so it holds from the first piece and lets the last one through.
 */
function holdReading(on: boolean): void {
  if (typeof document === "undefined") return;
  const talk = document.querySelector(`[data-testid="${IDS.message}"]`)?.closest("[aria-live]");
  if (on) talk?.setAttribute("aria-busy", "true");
  else talk?.removeAttribute("aria-busy");
}

/**
 * What a cancel took out of the conversation: all of it, or a change to drafts that stay as they were.
 * The engine may have had one message more than `was` shows, or have dropped a change before this.
 */
function cutFrom(was: AlfredState, now: AlfredState | null): AlfredState["messages"] {
  if (now?.phase !== "cancelled") return was.messages.slice(now?.messages.length);
  return now.messages.length > was.messages.length ? now.messages : was.messages;
}

/** Some of a request is on GitHub, or may be. */
const onGitHub = ({ filed, error }: AlfredState) => filed.length > 0 || error !== null;

/** The first of the new tickets in a request that has ended with all of them filed. */
const firstNew = ({ phase, revises, filed }: AlfredState): number | null =>
  phase === "filed" && !revises ? (filed[0] ?? null) : null;

/** What the user types or dictates goes to the focused field; a press on a button took focus there. */
function focusBar(): void {
  if (typeof document === "undefined") return;
  document.querySelector<HTMLElement>(`[data-testid="${IDS.input}"]`)?.focus();
}

/**
 * Waits until the browser process knows which field has focus; false when the page doesn't draw.
 * macOS starts dictation only if that process, which it asks, has a text field to type in. Chromium
 * tells it as the page draws its next frame, not at focus(). The first callback runs in that frame,
 * and the second a frame later, when the news, which travels apart from our own request, is there.
 */
function drawn(): Promise<boolean> {
  if (typeof requestAnimationFrame === "undefined") return Promise.resolve(true);
  return new Promise((done) => {
    setTimeout(done, NO_FRAMES_MS, false);
    requestAnimationFrame(() => requestAnimationFrame(() => done(true)));
  });
}
