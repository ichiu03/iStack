// What the window knows: the engine's answers and what the user is in the middle of. The core
// (core.ts) changes it; core-view.ts turns it into the View.
import type {
  AutoMergeSetting,
  Board,
  BoardTicket,
  CatchUp,
  CloudSetting,
  EvidencePage,
  Leftovers,
  Look,
  NamesSetting,
  ReportWindow,
  Results,
  RolesSetting,
  RunDecisions,
  TicketKey,
  VoiceSetting,
} from "../../../engine/src/api.ts";
import type { NamedSwitch } from "../bridge.ts";
import type { Panel } from "./view.ts";

/** One read of a finished ticket's proof. While it is read again, the last page stays. */
export interface ProofRead {
  state: "loading" | "read" | "failed";
  page: EvidencePage | null;
  error: string | null;
  at: number;
}

/**
 * A ticket kept on show while the board leaves it out: on its way through routing again, or gone
 * for a reason not known yet. The selection doesn't jump to a ticket the user didn't choose.
 */
export interface Held {
  ticket: BoardTicket;
  /** The number of the last board read that may still be from before. */
  after: number;
  /** The board lost it by itself: nothing can be done with it until a check of GitHub is done. */
  lost: boolean;
  /** GitHub was checked since, so the next board says whether it is still there. */
  checked: boolean;
}

/** The report of what the user missed (core-report.ts). */
export interface ReportState {
  /** The last one the engine gave; null when none was ever made. */
  last: CatchUp | null;
  /** The engine has said which one that is. */
  read: boolean;
  /** One is being read or made, for the user to wait for. */
  making: boolean;
  /** Why the last one asked for wasn't made. */
  error: string | null;
  /** When the user left the report for a ticket in it: back soon, they find the same one. */
  left: number | null;
}

/** What iStack left on this Mac (core-leftovers.ts). */
export interface LeftoversState {
  /** As the engine last listed it; null until the user asks. */
  found: Leftovers | null;
  doing: "looking" | "cleaning" | null;
  error: string | null;
  said: string | null;
  /** The ids the user said yes to, of those that aren't clean. */
  ticked: Set<string>;
}

/** What the window has read of a ticket's decision logs. */
export interface DecisionsRead {
  /** The ticket they are of, by `idOf`. */
  of: string | null;
  /** The last run's first; null until read. */
  runs: RunDecisions[] | null;
  error: string | null;
}

export const NOT_READ: DecisionsRead = { of: null, runs: null, error: null };

export interface State {
  look: Look;
  /** Null when all is well; else what is wrong, or that it is still connecting. */
  status: { state: "connecting" | "lost"; text: string } | null;
  board: Board | null;
  /** The ticket the user chose, by `idOf`; the view falls back to the first when it is gone. */
  selected: string | null;
  /** Where each ticket is on show, part by part (core-order.ts). */
  order: string[];
  /** When the user last touched the window: what they look at or point at stays where it is (core-order.ts). */
  touched: number;
  /** They just did something to a ticket, so the next board may put the list in order at once. */
  acted: boolean;
  /** A ticket just filed or changed: shown when the board first has it, unless that takes too long. */
  arriving: { number: number; until: number } | null;
  panel: Panel | null;
  /** Alfred's chat was open when another panel took its place: it shows again when that is closed. */
  chatUnder: boolean;
  whyOpen: boolean;
  /** The mistake the check passed that the user has open (core-planted.ts), by its id. */
  miss: number | null;
  /** The user has what is said of a newer pstack open (core-pstack.ts). */
  pstackOpen: boolean;
  /** By `idOf`. */
  held: Map<string, Held>;
  /** Tickets with a write on its way. */
  busy: Set<string>;
  /** A write that failed, until the user dismisses it. */
  failed: string | null;
  /** What the engine answered to something the user did that they should know, until they dismiss it. */
  told: string | null;
  /** The last ticket approved or sent back, which Z undoes. */
  last: string | null;
  /** A ticket just sent back may be undone until then. */
  sentBack: { id: string; until: number } | null;
  /** What the user is typing to change in a ticket's plan, by `idOf`. */
  planTexts: Map<string, string>;
  /** What the user is typing in answer to an agent's question, by ticket and question (core-question.ts). */
  answerTexts: Map<string, string>;
  /** By `proofKey`. */
  proofs: Map<string, ProofRead>;
  results: { window: ReportWindow; read: Results | null; error: string | null };
  voice: VoiceSetting | null;
  agents: NamedSwitch[];
  autoMerge: AutoMergeSetting | null;
  /** Whether tickets run in the cloud; the settings leave its switch out until it is read. */
  cloud: CloudSetting | null;
  /** What each of Claude's roles runs on; the settings leave them out until it is read. */
  roles: RolesSetting | null;
  report: ReportState;
  leftovers: LeftoversState;
  /** The names agents go by, once read; what the user is typing beside them, and what went wrong. */
  names: NamesSetting | null;
  nameText: string;
  namesError: string | null;
  /** What the user is typing for the outside reviewer's login, null for nothing, and what went wrong. */
  outsiderText: string | null;
  outsiderError: string | null;
  /** The same for today's own daily limit. */
  limitText: string | null;
  limitError: string | null;
  saving: boolean;
  settingsError: string | null;
  sync: { at: number | null; running: boolean; error: string | null };
  log: string;
  decisions: DecisionsRead;
}

/** What is the user's own and the same whichever repo is on show. */
export type Shared = Pick<
  State,
  | "touched"
  | ("look" | "voice" | "agents" | "roles" | "leftovers" | "saving" | "settingsError")
  | ("names" | "nameText" | "namesError" | "outsiderText" | "outsiderError")
  | ("limitText" | "limitError")
>;

export const sharedState = (): Shared => ({
  ...{ look: "midnight", touched: 0 },
  ...{ voice: null, agents: [], roles: null, saving: false, settingsError: null },
  ...{ names: null, nameText: "", namesError: null, outsiderText: null, outsiderError: null },
  ...{ limitText: null, limitError: null },
  leftovers: { found: null, doing: null, error: null, said: null, ticked: new Set() },
});

/** `own` with what is in `shared` read from there and written there, so that every repo's state has the same. */
function sharing(own: Omit<State, keyof Shared>, shared: Shared): State {
  const state = { ...own, ...shared };
  for (const name of Object.keys(shared) as (keyof Shared)[]) {
    Object.defineProperty(state, name, {
      enumerable: true,
      get: () => shared[name],
      set: (value) => Object.assign(shared, { [name]: value }),
    });
  }
  return state;
}

/** One repo's state at the start, on what it shares with the others'. */
export const firstState = (shared = sharedState()): State => sharing(ownState(), shared);

const ownState = (): Omit<State, keyof Shared> => ({
  ...{ board: null, selected: null, panel: null, whyOpen: false, miss: null },
  pstackOpen: false,
  ...{ chatUnder: false, arriving: null, order: [], acted: false },
  status: { state: "connecting", text: "Connecting to the engine…" },
  ...{
    held: new Map(),
    busy: new Set(),
    failed: null,
    told: null,
    last: null,
    sentBack: null,
    planTexts: new Map(),
    answerTexts: new Map(),
    proofs: new Map(),
  },
  results: { window: "30d", read: null, error: null },
  ...{ autoMerge: null, cloud: null },
  sync: { at: null, running: false, error: null },
  report: { last: null, read: false, making: false, error: null, left: null },
  ...{ log: "Loading…", decisions: NOT_READ },
});

export const hasTicket = (board: Board, id: string) =>
  board.tickets.some((one) => idOf(one) === id);

/** Lets go of the tickets that board number `read` has again, or that GitHub was checked for. */
function letGo(state: State, board: Board, read: number): void {
  for (const [id, { after, lost, checked }] of state.held) {
    if (!checked && !(hasTicket(board, id) && read > after)) continue;
    state.held.delete(id);
    if (lost) state.busy.delete(id);
  }
}

/**
 * Takes in board number `read`. What became of the ticket the user chose: "lost" when the board
 * has just left it out, so it is held until GitHub is checked; "gone" when it still does after.
 */
export function takeBoard(state: State, board: Board, read: number): "lost" | "gone" | null {
  const { selected } = state;
  const was = state.board?.tickets.find((one) => idOf(one) === selected);
  const waited = selected !== null && state.held.has(selected);
  letGo(state, board, read);
  const left = was && selected && !hasTicket(board, selected) && !state.held.has(selected);
  if (left && !waited && was.category !== "shipped") {
    state.held.set(selected, { ticket: was, after: read, lost: true, checked: false });
    state.busy.add(selected);
  }
  const held = [...state.held]
    .filter(([id]) => !hasTicket(board, id))
    .map(([, { ticket }]) => ticket);
  state.board = held.length ? { ...board, tickets: [...board.tickets, ...held] } : board;
  if (!left) return null;
  return state.held.has(selected) ? "lost" : "gone";
}

export const idOf = ({ repo, number }: TicketKey) => `${repo}#${number}`;

/** Work that is done: ready to check, or shipped. */
export const isFinished = ({ category }: BoardTicket) =>
  category === "ready" || category === "shipped";

/** The PR a finished ticket's proof is read from, at the commit that made it ready; else null. */
export function proofKey(ticket: BoardTicket): string | null {
  if (!isFinished(ticket) || !ticket.pr) return null;
  const head = ticket.run?.review?.head ?? ticket.run?.ci?.head ?? "";
  return `${idOf(ticket)}/${ticket.pr}@${head}`;
}

export const proofOf = (state: State, ticket: BoardTicket): ProofRead | null =>
  state.proofs.get(proofKey(ticket) ?? "") ?? null;

/** The engine's own words for a refusal, without the IPC and HTTP wrapping around them. */
export function problem(error: unknown): string {
  const text = (error as Error).message.replace(/^Error invoking remote method '[^']*': /, "");
  const body = /Engine answered \d+: (\{.*\})$/s.exec(text)?.[1];
  const plain = text.replace(/^(?:\w*Error: )+/, "");
  if (!body) return plain;
  try {
    return (JSON.parse(body) as { error?: string }).error ?? plain;
  } catch {
    return plain;
  }
}

/** Why the engine takes nothing for that repo, or not any more (which-repo.ts there); null for any other error. */
export const noSuchRepo = (error: unknown): string | null =>
  /Engine answered 40[09]:/.test((error as Error).message) ? problem(error) : null;

/** The engine's own words when it answered with an error; null when it didn't answer at all. */
export const refusal = (error: unknown): string | null =>
  /Engine answered \d+/.test((error as Error).message) ? problem(error) : null;

export const REOPEN = "Quit and reopen iStack.";

/** How the engine refuses what a ticket's state no longer allows (`onTicket`): with that state's name. */
const MOVED_ON = /^ticket \S+ is \w+; only an? \w+ ticket /;

/** Why the engine didn't do what the user asked: its own words, or that it is gone and what to do. */
export function whyNot(error: unknown): string {
  const why = refusal(error) ?? `the engine isn't answering. ${REOPEN}`;
  return MOVED_ON.test(why) ? "it has moved on since you last saw it. Look again." : why;
}
