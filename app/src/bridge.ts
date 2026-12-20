// What the preload script exposes to the window as `window.istack`. Types only: the sandboxed
// preload can't load local modules at run time.
import type {
  AgentSwitches,
  ApprovalQueue,
  Attempt,
  Effort,
  EffortSetting,
  EvidencePage,
  ReportWindow,
  ReviewsState,
  RoutedTicket,
  Runs,
  Settings,
  TicketKey,
  Voice,
} from "../../engine/src/api.ts";
import type { EngineConnection, LedgerView } from "./engine-client.ts";

export type ConnectionState = ({ ok: true } & EngineConnection) | { ok: false; error: string };

export interface IstackBridge {
  connection(): Promise<ConnectionState>;
  getSettings(): Promise<Settings>;
  setVoice(voice: Voice): Promise<Settings>;
  getAgents(): Promise<AgentSwitches>;
  setAgent(name: string, enabled: boolean): Promise<AgentSwitches>;
  getEffort(): Promise<EffortSetting>;
  setEffort(effort: Effort): Promise<EffortSetting>;
  ledgerReport(window: ReportWindow): Promise<LedgerView>;
  /** The conductor's approval queue. */
  queue(): Promise<ApprovalQueue>;
  /** Syncs GitHub's triage issues, routes them, then answers the queue. */
  sync(): Promise<ApprovalQueue>;
  /** `version` is the route version the queue showed for it (WaitingTicket). */
  approve(key: TicketKey, version: string): Promise<RoutedTicket>;
  unapprove(key: TicketKey): Promise<RoutedTicket>;
  /** `model` is a key under the agent's `models:`, e.g. "default". */
  reassign(key: TicketKey, agent: string, model: string): Promise<RoutedTicket>;
  setTicketEffort(key: TicketKey, effort: Effort): Promise<RoutedTicket>;
  sendBack(key: TicketKey): Promise<RoutedTicket>;
  requeue(key: TicketKey): Promise<RoutedTicket>;
  /** Sends a stopped ticket back for another AI review of its open PR. */
  reviewAgain(key: TicketKey): Promise<RoutedTicket>;
  /** Ends a pause of automatic reviews. */
  resumeReviews(): Promise<ReviewsState>;
  /** Layer 6's done check on PR `pr` of the engine's repo, as the evidence page shows it. */
  evidence(pr: number): Promise<EvidencePage>;
  /** Starts a worker on an approved ticket. */
  dispatch(key: TicketKey): Promise<Attempt>;
  /** The running and in-review tickets, with their log tails. */
  runs(): Promise<Runs>;
}

/** IPC channels between preload and main, one per bridge method. */
export type Channel =
  | "engine:connection"
  | "settings:get"
  | "settings:voice"
  | "agents:get"
  | "agents:set"
  | "effort:get"
  | "effort:set"
  | "ledger:report"
  | "conductor:queue"
  | "conductor:sync"
  | "conductor:decide"
  | "conductor:resume"
  | "evidence:get"
  | "conductor:runs";
