// What the window knows: the engine's answers and what the user is in the middle of. The core
// (core.ts) changes it; core-view.ts turns it into the View.
import type {
  Board,
  BoardTicket,
  Effort,
  EvidencePage,
  Look,
  NamesSetting,
  ReportWindow,
  Results,
  TicketKey,
  VoiceSetting,
} from "../../../engine/src/api.ts";
import type { NamedSwitch } from "../bridge.ts";
import type { Panel } from "./view.ts";

/** One read of a ready ticket's proof. While it is read again, the last page stays. */
export interface ProofRead {
  state: "loading" | "read" | "failed";
  page: EvidencePage | null;
  error: string | null;
  at: number;
}

export interface State {
  look: Look;
  /** Null when all is well; else what is wrong, or that it is still connecting. */
  status: { state: "connecting" | "lost"; text: string } | null;
  board: Board | null;
  /** The ticket the user chose, by `idOf`; the view falls back to the first when it is gone. */
  selected: string | null;
  panel: Panel | null;
  whyOpen: boolean;
  /**
   * A ticket on its way through routing again: the board leaves it out until it is routed, so it is
   * shown as it was, and the selection doesn't jump to a ticket the user didn't choose.
   */
  held: BoardTicket | null;
  /** Tickets with a write on its way. */
  busy: Set<string>;
  /** A write that failed, until the user dismisses it. */
  failed: string | null;
  /** The last ticket approved or sent back, which Z undoes. */
  last: string | null;
  /** A ticket just sent back may be undone until then. */
  sentBack: { id: string; until: number } | null;
  /** By `proofKey`. */
  proofs: Map<string, ProofRead>;
  results: { window: ReportWindow; read: Results | null; error: string | null };
  voice: VoiceSetting | null;
  agents: NamedSwitch[];
  effort: Effort | null;
  /** The names agents go by, once read; what the user is typing beside them, and what went wrong. */
  names: NamesSetting | null;
  nameText: string;
  namesError: string | null;
  saving: boolean;
  settingsError: string | null;
  sync: { at: number | null; running: boolean; error: string | null };
  log: string;
}

export const firstState = (): State => ({
  ...{ look: "midnight", board: null, selected: null, panel: null, whyOpen: false },
  status: { state: "connecting", text: "Connecting to the engine…" },
  ...{ held: null, busy: new Set(), failed: null, last: null, sentBack: null, proofs: new Map() },
  results: { window: "30d", read: null, error: null },
  ...{ voice: null, agents: [], effort: null, saving: false, settingsError: null },
  ...{ names: null, nameText: "", namesError: null },
  sync: { at: null, running: false, error: null },
  ...{ log: "Loading…", noAlfred: null },
});

/** The board with the held ticket still on it. */
export function withHeld(board: Board, held: BoardTicket | null): Board {
  const there = !held || board.tickets.some((one) => idOf(one) === idOf(held));
  return there ? board : { ...board, tickets: [...board.tickets, held] };
}

export const idOf = ({ repo, number }: TicketKey) => `${repo}#${number}`;

/** The PR a ready ticket's proof is read from, at the commit that made it ready; else null. */
export function proofKey(ticket: BoardTicket): string | null {
  if (ticket.category !== "ready" || !ticket.pr || !ticket.brief.done.length) return null;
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
