// The window's core: it asks the engine, keeps what the user is in the middle of, and draws the
// chosen look. Every change goes through the engine, and the board it answers next is what shows,
// so a refused change shows the ticket as it really is. See view.ts for what a look gets.
import type {
  Board,
  BoardTicket,
  Look,
  RoleTerms,
  TasteAnswer,
  TryState,
  Voice,
} from "../../../engine/src/api.ts";
import type { IstackBridge } from "../bridge.ts";
import { looks } from "../looks/index.ts";
import { OWN } from "../which.ts";
import { alfredPart } from "./alfred.ts";
import { active, cancellable } from "./alfred-view.ts";
import { autopilotPart } from "./core-autopilot.ts";
import { callPart } from "./core-call.ts";
import { decisionsPart } from "./core-decisions.ts";
import {
  byTestId,
  fitAll,
  LAST_SAID,
  listenForKeys,
  OPENER,
  reveal as revealOnPage,
  SELECTED,
  type Shortcut,
  toTop,
} from "./core-focus.ts";
import { leftoversPart } from "./core-leftovers.ts";
import { limitPart } from "./core-limit.ts";
import { lookingPart } from "./core-looking.ts";
import { plainLog } from "./core-names.ts";
import { listed, ordered, selectedTicket, takeOrder } from "./core-order.ts";
import { outsiderPart } from "./core-outsider.ts";
import { planPart, planUndone } from "./core-plan.ts";
import { missCards, missOf } from "./core-planted.ts";
import { problemsPart } from "./core-problems.ts";
import { PSTACK_CARD, pstackAnswer, pstackCards } from "./core-pstack.ts";
import { questionPart } from "./core-question.ts";
import { reportPart } from "./core-report.ts";
import { roughPart } from "./core-rough.ts";
import { stand, waitsFor } from "./core-stand.ts";
import {
  firstState,
  hasTicket,
  idOf,
  noSuchRepo,
  type ProofRead,
  problem,
  proofKey,
  proofOf,
  REOPEN,
  refusal,
  type State,
  takeBoard,
  whyNot,
} from "./core-state.ts";
import { namesPart } from "./core-tags.ts";
import { tastePart } from "./core-taste.ts";
import { buildView, type Notice, noticeOf } from "./core-view.ts";
import { alone } from "./frame.ts";
import { render } from "./h.ts";
import {
  type AlfredView,
  type Handlers,
  IDS,
  type Intent,
  type Panel,
  type TicketAction,
  type View,
} from "./view.ts";

/** How often the window reads the board and Alfred's state from the engine beside it. */
const POLL_MS = 1_000;
/** How often tickets sync from GitHub by themselves. */
const SYNC_MS = 120_000;
/** How long a ticket sent back may be undone, as long as an approval. */
const SENT_BACK_MS = 6_000;
/** Proof this old is read again when its ticket is opened. */
const PROOF_MS = 60_000;
/** How long A and S wait when another ticket took the place of the one on show. */
const UNREAD_MS = 1_000;
/** How long no key may be pressed, once the keyboard was taken out of the bar, before one is a shortcut. */
const PAUSE_MS = 1_000;
/** A new ticket that takes longer to come doesn't take the place of the one on show any more. */
const ARRIVING_MS = 30_000;
/** After this many failed reads in a row, the engine isn't coming back by itself. */
const STOPPED_AFTER = 5;

/** Does what the user needn't hear of when it fails. */
const quietly = (run: () => Promise<void>): Promise<void> =>
  Promise.resolve()
    .then(run)
    .catch(() => {});

/** One repo's part of the window, for what shows one or another (repos.ts). */
export interface Core {
  draw(): void;
  /**
   * It has come on show: reads anew what stood still meanwhile. When the user didn't ask for that
   * (`byItself`), no key is a shortcut until they have paused, as they may be typing.
   */
  came(byItself?: boolean): void;
  /** Asks again for the settings that a save in another repo's window may have changed. */
  readSwitches(): void;
  /** Says something the user should know, until they put it away. */
  tell(said: string): void;
}

/** One repo's window, which `bridge` asks about; `frame` is the page, shared with the other repos'. */
export function startCore(root: Element, bridge: IstackBridge, frame = alone(root)): Core {
  const state: State = firstState(frame.shared);
  const { shown } = frame;
  // Out of sight, it leaves the keyboard and what the user reads alone: both are on another repo.
  const focus = {
    restore: frame.focus.restore,
    to: (selector: string) => {
      if (shown()) frame.focus.to(selector);
    },
    later() {
      const to = frame.focus.later();
      return (selector: string) => {
        if (shown()) to(selector);
      };
    },
  };
  const reveal = (selector: string) => {
    if (shown()) revealOnPage(selector);
  };
  const alfred = alfredPart({
    ...{ bridge, shown },
    changed: () => draw(),
    showPanel: (open) => {
      if (open) showPanel("alfred");
      else closeChat();
    },
    filed: (first, toTicket) => {
      if (first !== null) leaveChat(first, toTicket);
      sync();
    },
    putBack: (ticket) => putBack(idOf(ticket)),
    keepUnsent: (text) => quietly(() => bridge.keepUnsent(text)),
  });

  const report = reportPart({ state, bridge, changed: () => draw() });
  const problems = problemsPart({ bridge, changed: () => draw(), focus: (one) => focus.to(one) });
  const rough = roughPart({
    ...{ bridge, changed: () => draw() },
    failed: (why) => {
      state.failed = why;
    },
  });
  const looking = lookingPart({ state, bridge, shown });
  const calls = callPart({ bridge, problems, rough, changed: () => draw() });

  /** The board's own name for a ticket it has. */
  const onBoard = (number: number) => {
    const ticket = state.board?.tickets.find((one) => one.number === number);
    return ticket ? idOf(ticket) : null;
  };

  /** With what the calls saved and agents reported, and on the ticket's page the way to that. */
  function withDrafts(view: View, now: number): View {
    const on = selectedTicket(state);
    const reported = on && problems.on(on.number);
    const reportedFirst = on !== null && waitsFor(on, state)?.press === "draft";
    const ticket = view.ticket && { ...view.ticket, reported, reportedFirst };
    return { ...view, ticket, call: calls.view(now, onBoard) };
  }
  const readDecisions = decisionsPart({
    ...{ state, bridge, ticket: () => selectedTicket(state), changed: () => draw() },
  });

  function draw(): void {
    if (!shown()) {
      frame.redraw();
      return;
    }
    document.documentElement.dataset.look = state.look;
    // Alfred's part takes its view as what the user now sees, so it is asked for only here.
    const now = Date.now();
    const own = autopilot.show(withDrafts(buildView(state, alfred.view(), now), now));
    const view = frame.around(own);
    render(root, looks[state.look].render(view, act), frame.which);
    fitAll();
    openOnDrafts(view);
    focus.restore();
  }

  let drafts = "";
  /**
   * New drafts in the chat start at the first, under what he says of them, after however long a talk;
   * while he changes them, the change asked for and his words are in sight. A yes to one brings up
   * the next. Then the user scrolls.
   */
  function openOnDrafts({ panel, alfred }: View): void {
    const { drafts: all, messages, yesFor } = alfred;
    const open = panel === "alfred" && all.length > 0;
    const shown = open ? JSON.stringify([all, messages.length, yesFor]) : "";
    if (shown && shown !== drafts) toDraft(alfred);
    drafts = shown;
  }

  function toDraft({ phase, messages, yesFor }: AlfredView): void {
    const at = yesFor || 0;
    toTop(`:nth-child(${at + 1} of ${byTestId(IDS.draft)})`);
    const hisWords = phase === "thinking" || messages.at(-1)?.from === "alfred";
    if (hisWords && at === 0) toTop(LAST_SAID);
  }

  // --- Reading

  /** When another ticket took the place of the one the user had on show, one of another repo too. */
  let swapped = 0;
  /** It came on show before it had a board. */
  let empty = false;

  /** The tickets to open on, the best first: the first the board has. */
  let openOn: string[] = [];

  /** The one Alfred is at a change to, then the one the user last turned to. */
  async function findPlace(): Promise<void> {
    const [now, last] = await Promise.all([
      bridge.alfred().catch(() => null),
      bridge.lastTicket().catch(() => ""),
    ]);
    const changing = (active(now) || cancellable(now)) && now?.revises;
    openOn = [...(changing ? [idOf(changing)] : []), last];
  }

  /** On the first board. */
  function takePlace(board: Board): void {
    if (state.board) return;
    state.selected = openOn.find((id) => hasTicket(board, id)) ?? null;
    if (empty) swapped = Date.now(); // its first ticket is on show from now on
  }

  /** The user turned to this ticket, so the app opens on it the next time. */
  const turnedTo = (id: string) => quietly(() => bridge.keepTicket(id));

  function keepBoard(board: Board, read: number): void {
    takePlace(board);
    const was = selectedTicket(state);
    if (was && !hasTicket(board, idOf(was))) pin(was);
    const left = takeBoard(state, board, read);
    autopilot.took();
    takeOrder(state, Date.now());
    state.status = null;
    if (left === "lost") sync(); // which finds out whether it is only being routed
    if (was) noteSwap(was, left === "gone");
    // From the first check of GitHub on, the ticket on show stays when others come before it.
    if (left === "gone" || state.sync.at || state.sync.error) pin();
    arrive();
    followDecisions();
  }

  /** Reads the logs of the ticket on show when their panel is open on one that is gone from there. */
  function followDecisions(): void {
    const on = selectedTicket(state);
    if (on && idOf(on) !== state.decisions.of) readDecisions();
  }

  /** Shows the ticket just filed or changed once the board has it, unless Alfred asks about another. */
  function arrive(): void {
    const { number, until } = state.arriving ?? {};
    const ticket = state.board?.tickets.find((one) => one.number === number);
    if (!ticket || !until) return;
    if (Date.now() < until && !alfred.asks()) {
      select(idOf(ticket));
      reveal(SELECTED);
      swapped = Date.now();
    }
    state.arriving = null;
  }

  /**
   * Until when J, K, A, S and Z do nothing: the keyboard went from the bar to a ticket by itself, and
   * the user may be typing. Picking a ticket doesn't end it, as a space typed on a card does that.
   */
  let keysHeld = 0;
  const holdKeys = () => {
    keysHeld = Date.now() + PAUSE_MS;
  };

  /** Whether a key pressed now is held; then the time starts again, so none in a sentence gets through. */
  function heldKey(): boolean {
    const held = Date.now() < keysHeld;
    if (held) holdKeys();
    return held;
  }

  /** The user has turned to a ticket since they pressed File it. */
  let turned = false;

  /**
   * Closes the chat once its tickets are filed or changed, for the first of them unless the user has
   * moved on. With `toTicket` the keyboard goes to the one on show, so A and S are keys, not letters,
   * once the user has stopped typing.
   */
  function leaveChat(number: number, toTicket: boolean): void {
    const on = state.panel === "alfred";
    if (on) back.alfred = OPENER.alfred; // the bar: what the chat was opened for is done
    closeChat();
    if (on && !turned) show(number);
    if (!on || !toTicket) return;
    focus.to(SELECTED);
    holdKeys();
  }

  /** Shows ticket `number`, just filed or changed, now or as soon as the board has it. */
  function show(number: number): void {
    state.arriving = { number, until: Date.now() + ARRIVING_MS };
    arrive();
  }

  /** Holds A and S when another ticket took the place of `was`, and says so when that is gone. */
  function noteSwap(was: BoardTicket, gone: boolean): void {
    const on = selectedTicket(state);
    if (!on || idOf(on) !== idOf(was)) swapped = Date.now();
    if (gone && was.category !== "shipped")
      state.failed = `#${was.number} is no longer open for work on GitHub.`;
  }

  /** The ticket on show is the user's choice from now on. */
  function pin(ticket = selectedTicket(state)): void {
    if (ticket) state.selected = idOf(ticket);
  }

  let reads = 0;
  let missed = 0;
  /** Reads the board; an answer overtaken by a later read is dropped. */
  async function refresh(): Promise<void> {
    const read = ++reads;
    const board = await bridge.board().catch((error: unknown) => {
      const why = noSuchRepo(error);
      if (why) frame.refused(why);
      return refusal(error);
    });
    if (read !== reads) return;
    if (board !== null) missed = 0;
    if (board !== null && typeof board === "object") keepBoard(board, read);
    else state.status = { state: "lost", text: unread(board) };
    draw();
    proofAfterTry();
  }

  let tried: TryState["phase"] | undefined;
  /** A pull request that wasn't opened may have changed since its proof was read: it is read again. */
  function proofAfterTry(): void {
    const now = state.board?.trying;
    const failed = now?.phase === "failed" && tried !== "failed";
    tried = now?.phase;
    if (failed && selectedTicket(state)?.pr === now.pr) readProof(true);
  }

  /** What to say when the board can't be read: `why`, or null when the engine didn't answer. */
  function unread(why: string | null): string {
    if (why) return `Couldn't read the tickets: ${why}`;
    missed += 1;
    if (missed >= STOPPED_AFTER) return `The engine stopped. ${REOPEN}`;
    return "Can't reach the engine. Trying again…";
  }

  async function readProof(force = false): Promise<void> {
    const ticket = selectedTicket(state);
    const key = ticket && proofKey(ticket);
    if (!key || !ticket.pr) return;
    const was = state.proofs.get(key);
    if (was?.state === "loading" || (was && !force)) return;
    const keep = (read: Partial<ProofRead>) => {
      const page = was?.page ?? null;
      state.proofs.set(key, { state: "loading", page, error: null, at: Date.now(), ...read });
      draw();
    };
    keep({});
    try {
      keep({ state: "read", page: await bridge.evidence(ticket.pr) });
    } catch (error) {
      keep({ state: "failed", error: whyNot(error) });
    }
  }

  /** GitHub answers: proof it couldn't give before is read again. */
  function proofAgain(): void {
    const ticket = selectedTicket(state);
    if (ticket && proofOf(state, ticket)?.state === "failed") readProof(true);
  }

  async function readLog(): Promise<void> {
    const ticket = selectedTicket(state);
    if (state.panel !== "log" || !ticket) return;
    const text = await bridge
      .log(ticket)
      .catch((error) => `Couldn't open the log: ${problem(error)}`);
    if (selectedTicket(state)?.number !== ticket.number) return; // another ticket was opened meanwhile
    state.log = plainLog(state, text) || "Nothing in the log yet.";
    draw();
  }

  /** Whether merging is held back changes with the reviews, so the settings ask again as they open. */
  async function readAutoMerge(): Promise<void> {
    const was = state.autoMerge;
    const now = await bridge.getAutoMerge().catch(() => was); // what they show stays
    if (state.saving || state.autoMerge !== was) return; // saved meanwhile
    state.autoMerge = now;
    draw();
  }

  /** Reads what the settings show, each time they open; the cloud's switch at the start too. */
  async function readAgain<K extends "cloud" | "roles">(what: K, read: () => Promise<State[K]>) {
    const was = state[what];
    try {
      const now = await read();
      if (state.saving || state[what] !== was) return; // saved meanwhile
      state[what] = now;
      draw();
    } catch {
      // What they show stays, and they ask again as they open.
    }
  }
  const readCloud = () => readAgain("cloud", () => bridge.getCloud());
  const readRoles = () => readAgain("roles", () => bridge.getRoles());

  async function readResults(): Promise<void> {
    const { window } = state.results;
    const keep = (more: Partial<State["results"]>) => {
      if (state.results.window !== window) return; // a later choice is on its way
      state.results = { window, read: null, error: null, ...more };
      draw();
    };
    keep({});
    await bridge.results(window).then(
      (read) => keep({ read }),
      (error) => keep({ error: whyNot(error) }),
    );
  }

  let syncing: Promise<void> | null = null;
  let syncAgain = false;
  /**
   * Checks GitHub and reads the board; asked for while it is at it, it checks once more after, and
   * every caller waits for that. Never throws.
   */
  function sync(): Promise<void> {
    if (syncing) syncAgain = true;
    syncing ??= check().finally(() => {
      syncing = null;
    });
    return syncing;
  }

  async function check(): Promise<void> {
    do {
      syncAgain = false;
      state.sync.running = true;
      draw();
      const waiting = [...state.held.values()].filter((one) => one.after <= reads);
      state.sync.error = await bridge.sync().then(() => null, whyNot);
      if (!state.sync.error) {
        state.sync.at = Date.now();
        for (const one of waiting) one.checked = true;
        proofAgain();
      }
      state.sync.running = syncAgain;
      await refresh();
    } while (syncAgain);
  }

  // --- Tickets

  /** One write on a ticket; whatever comes of it, the engine's board shows next. */
  async function write(ticket: BoardTicket, verb: string, run: () => Promise<unknown>) {
    const id = idOf(ticket);
    if (state.busy.has(id)) return false;
    state.busy.add(id);
    pin(ticket);
    state.failed = null;
    draw();
    const failed = await run().then(() => null, whyNot);
    if (failed) state.failed = `Couldn't ${verb} #${ticket.number}: ${failed}`;
    else state.report.left = null; // the report they left for it no longer says how things stand
    state.busy.delete(id);
    state.acted = true; // the list changes by what they did, so it may as well be in order
    await refresh();
    return !failed;
  }

  /** Has it routed anew, or as it was if the user sent it back. */
  const tryAgain = async (ticket: BoardTicket) => {
    const id = idOf(ticket);
    const requeue = async () => {
      const held = { ticket, after: Number.POSITIVE_INFINITY, lost: false, checked: false };
      state.held.set(id, held);
      await bridge.requeue(ticket, ticket.sent_back).catch((error) => {
        state.held.delete(id);
        throw error;
      });
      held.after = reads;
      alfred.leave(ticket);
    };
    await write(ticket, ticket.sent_back ? "put back" : "try again", async () => {
      if (!state.held.has(id)) await requeue(); // else it was, and only GitHub's check failed
      await sync(); // which routes it; a failure shows as one of GitHub's
    });
  };

  /**
   * Undoes Send back by itself, as nothing came of it, if the board still has the ticket stopped. The
   * ticket on show stays; a refusal shows as one of Try again's does.
   */
  function putBack(id: string): void {
    const ticket = state.board?.tickets.find((one) => idOf(one) === id);
    if (!ticket || !(offers(ticket, "undo") || offers(ticket, "tryAgain"))) return;
    const on = state.selected;
    if (state.last === id) state.last = null;
    tryAgain(ticket);
    if (!on || on === id) return;
    state.selected = on;
    draw();
  }

  /** Alfred asks what to change in a ticket the user sent back. */
  function askChange({ repo, number }: BoardTicket): void {
    const asked = alfred.revise({ repo, number }, `#${number}`);
    draw();
    // While he is on something else, what is typed goes to that: the bar isn't the place yet.
    focus.to(asked ? byTestId(IDS.input) : SELECTED);
    back.alfred = SELECTED; // Send back is gone, and from its ticket Z undoes it
  }

  const actions: Record<TicketAction, (ticket: BoardTicket) => unknown> = {
    async approve(ticket) {
      const { version = "" } = ticket.waiting ?? {};
      if (await write(ticket, "approve", () => bridge.approve(ticket, version))) {
        state.last = idOf(ticket);
      }
    },
    async sendBack(ticket) {
      if (!(await write(ticket, "send back", () => bridge.sendBack(ticket)))) return;
      state.last = idOf(ticket);
      state.sentBack = { id: idOf(ticket), until: Date.now() + SENT_BACK_MS };
      askChange(ticket);
    },
    keep: (ticket) => write(ticket, "keep", () => bridge.sendBack(ticket)),
    change: askChange,
    async undo(ticket) {
      if (state.last === idOf(ticket)) state.last = null;
      if (state.panel === "alfred") showPanel(null); // it was asking what to change
      if (ticket.state !== "approved") return tryAgain(ticket);
      const undone = await write(ticket, "undo", () => bridge.unapprove(ticket));
      if (undone) planUndone(ticket, state);
      draw();
    },
    run: (ticket) => write(ticket, "start", () => bridge.dispatch(ticket)),
    stop: (ticket) => write(ticket, "stop", () => bridge.stop(ticket)),
    tryAgain,
    reviewAgain: (ticket) => write(ticket, "review", () => bridge.reviewAgain(ticket)),
    withoutOutside: (ticket) => write(ticket, "go on with", () => bridge.withoutOutside(ticket)),
    askOutside: (ticket) => write(ticket, "ask for a review of", () => bridge.askOutside(ticket)),
    tryIt(ticket) {
      const { pr } = ticket;
      const head = proofOf(state, ticket)?.page?.pr.head; // the version on show, and no other
      if (pr && head) return write(ticket, "try", () => bridge.tryStart(pr, head));
    },
    closeTry: (ticket) => write(ticket, "close the sample app of", () => bridge.tryStop()),
    resume: (ticket) => write(ticket, "resume the review of", () => bridge.resumeReviews()),
    settings: () => showPanel("settings"),
    openPr(ticket) {
      const pr = waitsFor(ticket, state)?.pr ?? ticket.pr; // of one with a secret, only the first has it
      window.open(`https://github.com/${ticket.repo}/pull/${pr}`);
    },
    openFirst(ticket) {
      const first = waitsFor(ticket, state)?.first;
      if (first) window.open(first.link);
    },
    openRuns: ({ repo }) => window.open(`https://github.com/${repo}/actions`),
  };

  const offers = (ticket: BoardTicket | null | undefined, action: TicketAction) =>
    !!ticket && stand(ticket, state, Date.now()).actions.includes(action);

  /** Does `action` only if the ticket on show offers it now, and the user could have read it. */
  function doAction(action: TicketAction): void {
    const ticket = selectedTicket(state);
    if (!ticket || state.busy.has(idOf(ticket)) || !offers(ticket, action)) return;
    const decides = ["approve", "sendBack", "keep"].includes(action);
    if (decides && Date.now() - swapped < UNREAD_MS) return;
    turnedTo(idOf(ticket));
    actions[action](ticket);
  }

  /** On the ticket on show, a change to its route. */
  function change(verb: string, run: (ticket: BoardTicket) => Promise<unknown>) {
    const ticket = selectedTicket(state);
    if (!ticket) return;
    turnedTo(idOf(ticket));
    return write(ticket, verb, () => run(ticket));
  }

  function select(id: string): void {
    const asked = alfred.asks();
    const left = asked !== null && idOf(asked) !== id;
    if (left) alfred.leaveQuestion(true);
    if (id !== state.selected) Object.assign(state, { whyOpen: false, log: "Loading…" });
    Object.assign(state, { selected: id, arriving: null, miss: null, pstackOpen: false });
    swapped = 0;
    turned = true;
    turnedTo(id);
    draw();
    if (left) focus.to(SELECTED); // the chat that closed gave it to the ticket before
    const ticket = selectedTicket(state);
    const read = ticket && state.proofs.get(proofKey(ticket) ?? "");
    readProof(!!read && Date.now() - read.at > PROOF_MS);
    readLog();
    readDecisions();
  }

  /** The user picks a ticket: a chat with nothing left to do in it makes way, so A and S work. */
  function pick(id: string): void {
    const over = alfred.over();
    const covered = over && state.panel === "alfred";
    if (over) closeChat();
    select(id);
    if (covered) focus.to(SELECTED); // the chat that closed gave it to the bar
  }

  // --- Panels and settings

  const readSwitches = () => Promise.all([readAutoMerge(), readCloud(), readRoles()]);

  const OPENED: Record<Panel, () => unknown> = {
    ...{ alfred: () => {}, settings: readSwitches, results: readResults, log: readLog },
    ...{ report: report.opened, decisions: readDecisions },
  };

  /**
   * Where focus goes when each panel closes; for Alfred's, the ticket if Send back opened it; for the
   * report, the ticket the user left it for.
   */
  const back = { ...OPENER };

  function showPanel(panel: Panel | null): void {
    const was = state.panel;
    const covers = panel !== null && panel !== "alfred";
    state.chatUnder = covers && (was === "alfred" || state.chatUnder);
    state.panel = panel;
    draw();
    if (panel) opened(panel);
    else if (was) closed(was);
  }

  /**
   * The user closes the panel on show: Alfred's chat comes back if it was open under it. Closing the
   * chat ends his question about a ticket; by its button (`undo`) that undoes Send back as well, while
   * after Escape the ticket keeps its own Undo.
   */
  function leavePanel(undo: boolean): void {
    if (state.panel === "alfred") alfred.leaveQuestion(undo);
    const covering = state.chatUnder ? state.panel : null;
    showPanel(covering && "alfred");
    if (covering) focus.to(back[covering]);
  }

  /** Closes the chat, on show or under another panel. */
  function closeChat(): void {
    if (state.panel === "alfred") showPanel(null);
    else dropChat();
  }

  /** The chat under the panel on show has nothing left to come back for. */
  function dropChat(): void {
    state.chatUnder = false;
    back.alfred = OPENER.alfred;
  }

  function opened(panel: Panel): void {
    OPENED[panel]();
    if (panel === "alfred") return; // focus stays: it opens while the user types to him
    focus.to(byTestId(IDS.panelClose));
  }

  function closed(panel: Panel): void {
    focus.to(back[panel]);
    Object.assign(back, OPENER);
  }

  /**
   * Saves a setting, then shows what the engine saved; a failure says why, in `error`, where the
   * user can see it, and changes nothing.
   */
  async function save<T>(
    run: () => Promise<T>,
    keep: (saved: T) => void,
    error: "settingsError" | "namesError" | "outsiderError" | "limitError" = "settingsError",
  ): Promise<void> {
    if (state.saving) return;
    state.saving = true;
    state[error] = null;
    draw();
    await run().then(keep, (why) => {
      state[error] = `Couldn't save: ${whyNot(why)}`;
    });
    state.saving = false;
    draw();
    reveal(byTestId(IDS[error])); // drawn only when something is wrong
    if (!shown()) frame.saved();
  }

  async function setLook(look: Look): Promise<void> {
    const was = state.look;
    state.look = look; // at once: the engine only keeps it for next time
    draw();
    await bridge.setLook(look).catch((error) => {
      state.look = was;
      state.settingsError = `Couldn't save the look: ${whyNot(error)}`;
      draw();
      reveal(byTestId(IDS.settingsError));
    });
  }

  const other = (now: string | null | undefined): Voice => (now === "on" ? "off" : "on");

  /** The switches that aren't an agent's, each to the other way. */
  const SWITCHES: Record<string, () => Promise<void>> = {
    voice: () =>
      save(
        () => bridge.setVoice(other(state.voice)),
        ({ voice }) => {
          state.voice = voice;
        },
      ),
    auto_merge: () =>
      save(
        () => bridge.setAutoMerge(other(state.autoMerge?.auto_merge)),
        (saved) => {
          state.autoMerge = saved;
        },
      ),
    cloud: () =>
      save(
        () => bridge.setCloud(other(state.cloud?.cloud)),
        (saved) => {
          state.cloud = saved;
        },
      ),
    daily_limit: () =>
      save(
        // The board has it, with what today has spent.
        () => bridge.setDailyLimit(other(state.board?.daily_limit?.daily_limit)).then(refresh),
        () => {},
      ),
    planted: () =>
      save(
        () => bridge.setPlanted(other(state.board?.planted?.planted)).then(refresh),
        () => {},
      ),
  };

  function toggle(id: string): Promise<void> {
    const own = SWITCHES[id];
    if (own) return own();
    const on = state.agents.find((agent) => agent.name === id)?.enabled;
    return save(
      () => bridge.setAgent(id, !on),
      (agents) => {
        state.agents = agents;
      },
    );
  }

  /** Has `role` run on what they picked, from its next run on; the board says what tickets then run on. */
  const setRole = (role: string, change: Partial<RoleTerms>): Promise<void> => {
    const one = state.roles?.roles.find((known) => known.role === role)?.role;
    if (!one) return Promise.resolve();
    return save(
      () => bridge.setRole(one, change),
      (saved) => {
        state.roles = saved;
        quietly(refresh);
      },
    );
  };

  const names = namesPart({
    ...{ state, changed: draw, focus: focus.to },
    save: (list, keep) => save(() => bridge.setNames(list), keep, "namesError"),
  });
  const outsider = outsiderPart({
    ...{ state, changed: draw, focus: focus.to },
    save: (login, keep) => save(() => bridge.setOutside(login), keep, "outsiderError"),
  });
  const limit = limitPart({
    ...{ state, changed: draw, later: focus.later },
    save: (today, keep) =>
      save(() => bridge.setTodaysLimit(today).then(refresh), keep, "limitError"),
  });

  const leftovers = leftoversPart({ state, bridge, changed: () => draw() });

  /** The user's word on a copy of the ticket on show, as that says it is. */
  function copy(attempt: number | null, choice: "keep" | "delete") {
    const ticket = selectedTicket(state);
    const asked = ticket?.copies?.find((one) => one.attempt === attempt && !one.going);
    if (!ticket || !asked || Date.now() - swapped < UNREAD_MS) return;
    turnedTo(idOf(ticket));
    const answer = { attempt, print: asked.print, choice };
    return write(ticket, `${choice} the unsaved work of`, () => bridge.answerCopy(ticket, answer));
  }
  const autopilot = autopilotPart({ bridge, state, changed: draw, refresh: () => refresh() });
  const plan = planPart({
    ...{ state, changed: draw, ticket: () => selectedTicket(state) },
    ask: (ticket, version, text) => {
      turnedTo(idOf(ticket));
      return write(ticket, "change the plan of", () => bridge.changePlan(ticket, version, text));
    },
  });

  const questions = questionPart({
    ...{ state, changed: draw, ticket: () => selectedTicket(state) },
    isUnread: () => Date.now() - swapped < UNREAD_MS,
    send: (ticket, which, said) => {
      turnedTo(idOf(ticket));
      return write(ticket, "answer", () => bridge.answerQuestion(ticket, { ...which, ...said }));
    },
  });

  const taste = tastePart({
    ...{ state, ticket: () => selectedTicket(state) },
    ask: async (ticket, pick) => {
      turnedTo(idOf(ticket));
      let answer: TasteAnswer | null = null;
      await write(ticket, "change", async () => {
        answer = await bridge.pickTaste(ticket, pick);
      });
      return answer;
    },
    starts: (ticket) => {
      state.last = idOf(ticket);
    },
    drafted: () => alfred.poll(), // his chat opens on it
  });

  function resumeReviews(): Promise<void> {
    state.failed = null;
    draw();
    return bridge.resumeReviews().then(refresh, (error) => {
      state.failed = `Couldn't resume reviews: ${whyNot(error)}`;
      draw();
    });
  }

  /** Opens what is said of a mistake the check passed, or closes it. */
  function openMiss(id: number): void {
    state.miss = state.miss === id ? null : id;
    state.pstackOpen = false;
    draw();
    reveal(byTestId(IDS.notice));
  }

  /** The user has read it: it goes. */
  function seeMiss(): Promise<void> | undefined {
    const { miss } = state;
    if (miss === null) return;
    return bridge.seePlanted(miss).then(
      () => {
        state.miss = null;
        return refresh();
      },
      (error) => {
        state.failed = `Couldn't put that away: ${whyNot(error)}`;
        draw();
      },
    );
  }

  /** Opens what is said of a newer pstack, or closes it. */
  function openPstack(): void {
    state.pstackOpen = !state.pstackOpen;
    state.miss = null;
    draw();
    reveal(byTestId(IDS.notice));
  }

  /** The user has said whether to use it, or that they want one in use no longer. */
  function answerPstack(said: { id: number; use: boolean } | null): Promise<void> | undefined {
    if (!said) return;
    return bridge.answerPstack(said.id, said.use).then(
      () => {
        state.pstackOpen = false;
        return refresh();
      },
      (error) => {
        state.failed = `Couldn't note that about pstack: ${whyNot(error)}`;
        draw();
      },
    );
  }

  /** What the button of each does; `other` for its second one. */
  const NOTICES: Record<Notice["kind"], (other: boolean) => unknown> = {
    failed: () => {
      state.failed = null;
      draw();
    },
    told: () => {
      state.told = null;
      draw();
    },
    proof: () => readProof(true),
    sync,
    planted: seeMiss,
    pstack: (other) => answerPstack(pstackAnswer(state, other)),
    paused: resumeReviews,
    main: () => {},
    report: () => showPanel("report"),
    checks: () => {}, // it has no button: only GitHub's settings can switch a check back on
    limits: () => {}, // nor has this one: the file is put right by hand
    left: () => {},
    off: () => {},
  };

  // --- Intents and keys

  const handlers: Handlers = {
    select: ({ ticket }) => {
      if (ticket === PSTACK_CARD) return openPstack();
      const miss = missOf(ticket);
      return miss === null ? pick(ticket) : openMiss(miss);
    },
    openGroup: ({ category }) => {
      const [first] = ordered(state, category);
      const [miss] = category === "needs_yes" ? [...missCards(state), ...pstackCards(state)] : [];
      if (!first && miss) return focus.to(`[data-ticket="${miss.id}"]`);
      if (first) pick(idOf(first));
      focus.to(SELECTED);
    },
    panel: ({ panel }) =>
      panel === null || panel === state.panel ? leavePanel(true) : showPanel(panel),
    ticket: ({ action }) => doAction(action),
    toggleWhy: () => {
      pin();
      state.whyOpen = !state.whyOpen;
      draw();
    },
    assign: ({ choice }) => {
      const [agent = "", model = ""] = choice.split("/");
      return change("change the model of", (ticket) => bridge.reassign(ticket, agent, model));
    },
    ticketEffort: ({ effort }) =>
      change("change the effort of", (ticket) => bridge.setTicketEffort(ticket, effort)),
    openLog: () => {
      pin();
      showPanel("log");
    },
    openDecisions: () => {
      pin();
      showPanel("decisions");
    },
    openIssue: () => {
      const ticket = selectedTicket(state);
      if (ticket) window.open(`https://github.com/${ticket.repo}/issues/${ticket.number}`);
    },
    openRepo: () => {
      if (state.board) window.open(`https://github.com/${state.board.repo}`);
    },
    notice: ({ other = false }) => {
      const shown = noticeOf(state);
      if (shown) return NOTICES[shown.kind](other);
    },
    resultsWindow: ({ window }) => {
      state.results = { window, read: null, error: null };
      return readResults();
    },
    setLook: ({ look }) => setLook(look),
    toggle: ({ id }) => toggle(id),
    ...{ ...names, ...leftovers, ...plan, ...questions, ...taste },
    copy: ({ attempt, choice }) => copy(attempt, choice),
    roleModel: ({ role, model }) => setRole(role, { model }),
    roleEffort: ({ role, effort }) => setRole(role, { effort }),
    ...{ ...outsider, ...limit },
    ...autopilot.handlers,
    ...calls.handlers,
    ...problems.handlers,
    rough: (intent) => {
      if (intent.action === "again" && state.panel === "report") {
        showPanel(null); // from the report, whose own words never change
        calls.unfold();
      }
      return rough.handlers.rough(intent);
    },
    showDrafts: (intent) => {
      showPanel(null); // it may lie over them
      calls.unfold();
      problems.handlers.showDrafts(intent);
    },
    // What GitHub said may be longer than the line it replaces, and end out of view.
    syncNow: () => sync().then(() => reveal(`:has(> ${byTestId(IDS.sync)})`)),
    makeReport: report.make,
    showTicket: ({ ticket }) => {
      state.report.left = Date.now();
      select(ticket);
      back.report = SELECTED;
      showPanel(null);
    },
    showFiled: ({ number }) => {
      showPanel(null);
      dropChat();
      show(number);
      focus.to(SELECTED);
    },
    openLink: ({ link }) => window.open(link), // main opens only what it knows the engine gave
    resumeReviews,
    pstackBack: ({ id }) => answerPstack({ id, use: false }),
  };

  function act(intent: Intent): void {
    state.touched = Date.now();
    if (frame.act(intent)) return;
    if (intent.do === "file") turned = false;
    // They give the caret back to the bar, so a chat they close must too.
    if (intent.do === "cancelAlfred" || intent.do === "leaveChange") back.alfred = OPENER.alfred;
    if (alfred.handle(intent)) return;
    (handlers[intent.do] as ((intent: Intent) => unknown) | undefined)?.(intent);
  }

  function move(by: 1 | -1): void {
    const all = listed(state).map(idOf);
    const ticket = selectedTicket(state);
    const next = ticket && all[all.indexOf(idOf(ticket)) + by];
    if (!next) return;
    pick(next);
    focus.to(SELECTED);
  }

  /** Undoes the ticket on show, else the last approve or send back, wherever the user is since. */
  function undoLast(): void {
    if (!offers(selectedTicket(state), "undo")) {
      const last = listed(state).find((one) => idOf(one) === state.last);
      if (!last || !offers(last, "undo")) {
        state.last = null;
        return;
      }
      select(idOf(last));
    }
    doAction("undo");
  }

  // A yes needs the ticket in sight: with a panel open, A and S do nothing.
  const unlessHidden = (action: TicketAction) => () => {
    if (!state.panel) act({ do: "ticket", action });
  };
  const KEYS: Record<Shortcut, () => void> = {
    ...{ j: () => move(1), k: () => move(-1), z: undoLast },
    ...{ a: unlessHidden("approve"), s: unlessHidden("sendBack") },
  };

  // --- Start

  async function loadSettings(): Promise<void> {
    const load = <T>(read: Promise<T>, keep: (saved: T) => void) =>
      read.then(keep, (error) => {
        // Another repo that the engine won't have: its notice says so, and these are all repos' settings.
        if (frame.which !== OWN && noSuchRepo(error)) return;
        state.settingsError = `Couldn't load the settings: ${whyNot(error)}`;
      });
    const shared = () =>
      Promise.all([
        load(bridge.getLook(), ({ look }) => {
          state.look = look;
        }),
        load(bridge.getSettings(), ({ voice }) => {
          state.voice = voice;
        }),
        load(bridge.getAgents(), (agents) => {
          state.agents = agents;
        }),
        load(bridge.getNames(), (saved) => {
          state.names = saved;
        }),
      ]);
    await Promise.all([
      frame.load(shared),
      load(bridge.getAutoMerge(), (saved) => {
        state.autoMerge = saved;
      }),
      readCloud(),
    ]);
  }

  const readAll = () =>
    Promise.all([refresh(), alfred.poll(), readLog(), calls.poll(), problems.poll(), rough.poll()]);

  async function poll(): Promise<void> {
    if (shown()) {
      await readAll();
      readProof();
    }
    quietly(looking.tick);
    setTimeout(poll, POLL_MS);
  }

  /** It knows which ticket to open on, so the board may come. */
  let ready = false;

  function came(byItself = false): void {
    swapped = Date.now();
    empty = !state.board;
    drafts = ""; // the chat is drawn anew, and starts at the first of them again
    alfred.came();
    if (byItself) holdKeys();
    draw();
    if (!ready) return; // it reads all that as it starts
    readAll();
    readSwitches(); // another repo's window may have changed them
  }

  /** With no tickets, all there is to do is tell Alfred something: the caret waits in his bar. */
  function invite(): void {
    if (Date.now() < keysHeld) return; // they are typing, and not to him
    const idle = shown() && document.activeElement === document.body && !state.panel;
    if (idle && !state.board?.tickets.length) focus.to(byTestId(IDS.input));
  }

  async function start(): Promise<void> {
    listenForKeys(
      (key) => {
        state.touched = Date.now();
        KEYS[key]();
      },
      () => {
        if (!frame.escape() && state.panel) leavePanel(false);
      },
      heldKey,
      shown,
    );
    draw();
    quietly(async () => alfred.restore(await bridge.unsent()));
    const connection = await bridge.connection();
    if (!connection.ok) {
      const why = connection.error.replace(/[.\s]+$/, "");
      state.status = {
        state: "lost",
        text: `Can't start the engine: ${why}. ${REOPEN}`,
      };
      return draw();
    }
    await loadSettings();
    report.read();
    await quietly(findPlace);
    ready = true;
    await poll();
    if (state.selected) reveal(SELECTED);
    sync().then(invite);
    // Out of sight too for iStack's own, which nothing but the window checks; the engine checks the others.
    setInterval(() => (frame.which === OWN || shown()) && sync(), SYNC_MS);
  }

  start();
  return {
    ...{ draw, came, readSwitches },
    tell(said) {
      state.told = said;
      draw();
    },
  };
}
